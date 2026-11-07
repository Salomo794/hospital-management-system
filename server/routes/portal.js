const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const pool = require('../config/database');
const { authenticate, authenticatePortal, authorize, readBearerToken } = require('../middleware/auth');
const {
  ApiError, asyncHandler, parseInteger, withTransaction,
} = require('../utils/http');
const { randomUUID } = require('../utils/ids');
const { FixedWindowRateLimiter } = require('../utils/rateLimiter');
const { isPaymentMethod, MOBILE_MONEY_METHOD } = require('../config/paymentMethods');
const { publicConfig: mobileMoneyPublicConfig } = require('../config/mobileMoney');
const { patientBalance } = require('../utils/bills');
const { zonedDate, zonedDateTime } = require('../config/time');

const CHECKIN_TRANSITIONS = {
  waiting: new Set(['in_consultation', 'completed', 'no_show', 'cancelled']),
  in_consultation: new Set(['completed', 'no_show', 'cancelled']),
  completed: new Set(),
  no_show: new Set(),
  cancelled: new Set(),
};
const portalLoginLimiter = new FixedWindowRateLimiter({ windowMs: 15 * 60 * 1000, max: 8 });
const checkinLimiter = new FixedWindowRateLimiter({ windowMs: 5 * 60 * 1000, max: 20 });
// Guessing a PIN for one patient is limited separately from overall kiosk volume,
// so a busy reception desk is not locked out by someone probing a single record.
const checkinPinLimiter = new FixedWindowRateLimiter({ windowMs: 15 * 60 * 1000, max: 8 });
// Compared against when no patient matches, so an unknown identifier costs the
// same bcrypt work as a wrong PIN and response time does not reveal which exists.
const DUMMY_PIN_HASH = bcrypt.hashSync('not-a-real-portal-pin', 10);
const INVALID_CHECKIN_CREDENTIALS = 'Invalid patient credentials';

// A patient who is already signed in to the portal proves who they are with that
// session. Anyone else is treated as an anonymous kiosk user and must supply the
// portal PIN. A malformed or revoked token is rejected, never silently downgraded.
const portalSessionIfPresent = (req, res, next) => (
  readBearerToken(req) ? authenticatePortal(req, res, next) : next()
);

function paymentsEnabled() {
  // Online patient payments are intentionally disabled. All patient balances are
  // settled in person at the cashier, which keeps the flow auditable and avoids
  // collecting money through an unapproved online channel.
  return false;
}

// The portal has no provider-backed payment path. Patient balances are settled in
// person at the cashier and any online payment attempt is rejected explicitly.
function payBillByMobileMoney(req, res, id) {
  throw new ApiError(503, 'Payments are processed at the cashier. Please pay in person.');
}

// Polls a portal-initiated charge. `?sync=1` asks the provider directly, which
// is what the browser does while the patient is still typing their PIN.
router.get('/bills/:id/mobile-money/:paymentId', authenticatePortal, asyncHandler(async (req, res) => {
  throw new ApiError(503, 'Payments are processed at the cashier. Please pay in person.');
}));

async function findPatientByIdentifier(identifier) {
  const value = String(identifier || '').trim();
  if (!value) return [];
  const isQrToken = /^HMS:CHECKIN:/i.test(value);
  const lookup = isQrToken ? value.replace(/^HMS:CHECKIN:/i, '') : value;
  if (isQrToken) {
    const [rows] = await pool.query('SELECT * FROM patients WHERE uuid = ? LIMIT 2', [lookup]);
    return rows;
  }
  const [rows] = await pool.query(
    `SELECT * FROM patients
     WHERE mrn = ? OR uuid = ? OR UPPER(access_code) = ? OR phone = ? OR LOWER(email) = ?
     LIMIT 2`,
    [value, value, value.toUpperCase(), value, value.toLowerCase()]
  );
  return rows;
}

router.post('/login', asyncHandler(async (req, res) => {
  const identifier = typeof req.body?.identifier === 'string' ? req.body.identifier.trim() : '';
  const portalPin = typeof req.body?.portal_pin === 'string' ? req.body.portal_pin : '';
  if (!identifier || !portalPin) throw new ApiError(400, 'MRN, access code, phone, or email and portal PIN are required');

  const limitKey = `portal:${req.ip}:${identifier.toLowerCase()}`;
  const limit = portalLoginLimiter.consume(limitKey);
  if (!limit.allowed) {
    res.setHeader('Retry-After', limit.retryAfterSeconds);
    throw new ApiError(429, 'Too many portal login attempts. Please try again later.');
  }

  const matches = await findPatientByIdentifier(identifier);
  if (matches.length > 1) throw new ApiError(409, 'Identifier is ambiguous. Use the patient MRN or QR code.');
  const patient = matches[0];
  const pinMatches = patient?.portal_pin && await bcrypt.compare(portalPin, patient.portal_pin);
  if (!patient || !pinMatches) throw new ApiError(401, 'Invalid patient credentials');
  if (patient.status !== 'active') throw new ApiError(403, 'This patient record is inactive');

  portalLoginLimiter.reset(limitKey);
  const token = jwt.sign(
    { pid: patient.id, portal: true, psv: patient.portal_session_version },
    process.env.JWT_SECRET,
    { expiresIn: process.env.PORTAL_JWT_EXPIRE || '24h' }
  );
  res.json({
    token,
    payments_enabled: paymentsEnabled(),
    patient: {
      id: patient.id,
      uuid: patient.uuid,
      mrn: patient.mrn,
      first_name: patient.first_name,
      last_name: patient.last_name,
      date_of_birth: patient.date_of_birth,
      gender: patient.gender,
      blood_type: patient.blood_type,
      phone: patient.phone,
      email: patient.email,
    },
  });
}));

router.post('/checkin', portalSessionIfPresent, asyncHandler(async (req, res) => {
  const purpose = typeof req.body?.purpose === 'string' ? req.body.purpose.trim().slice(0, 200) : null;
  const limit = checkinLimiter.consume(`checkin:${req.ip}`);
  if (!limit.allowed) {
    res.setHeader('Retry-After', limit.retryAfterSeconds);
    throw new ApiError(429, 'Too many check-in attempts. Please wait before trying again.');
  }

  let patient = req.patient;
  if (!patient) {
    // An MRN, phone number, email, or QR value is an identifier, not a secret, so
    // it is never enough on its own to check someone in or to learn whether they
    // are registered.
    const identifier = typeof req.body?.identifier === 'string' ? req.body.identifier.trim() : '';
    const portalPin = typeof req.body?.portal_pin === 'string' ? req.body.portal_pin : '';
    if (!identifier || !portalPin) throw new ApiError(400, 'Identifier and portal PIN are required');

    const pinKey = `checkin-pin:${req.ip}:${identifier.toLowerCase()}`;
    const pinLimit = checkinPinLimiter.consume(pinKey);
    if (!pinLimit.allowed) {
      res.setHeader('Retry-After', pinLimit.retryAfterSeconds);
      throw new ApiError(429, 'Too many check-in attempts. Please wait before trying again.');
    }

    const matches = await findPatientByIdentifier(identifier);
    // Unknown, ambiguous, wrong-PIN and PIN-less records all answer identically.
    const candidate = matches.length === 1 ? matches[0] : null;
    const pinMatches = await bcrypt.compare(portalPin, candidate?.portal_pin || DUMMY_PIN_HASH);
    if (!candidate || !candidate.portal_pin || !pinMatches) {
      throw new ApiError(401, INVALID_CHECKIN_CREDENTIALS);
    }
    if (candidate.status !== 'active') throw new ApiError(403, 'This patient record is inactive.');
    checkinPinLimiter.reset(pinKey);
    patient = candidate;
  }

  const result = await withTransaction(pool, async connection => {
    // The check-in clock is the hospital's wall clock, not the server's UTC one,
    // and 'today' is the hospital's calendar day.
    const checkinTime = zonedDateTime();
    const today = zonedDate();
    const [todayAppointments] = await connection.query(
      `SELECT id, appointment_time, type, reason FROM appointments
       WHERE patient_id = ? AND appointment_date = ? AND status = 'scheduled'
       ORDER BY appointment_time ASC LIMIT 1`,
      [patient.id, today]
    );
    const [recentCheckins] = await connection.query(
      `SELECT * FROM checkins
       WHERE patient_id = ? AND checkin_date = ?
       ORDER BY id DESC LIMIT 1`,
      [patient.id, today]
    );

    let checkin = recentCheckins[0];
    if (checkin) {
      if (!['waiting', 'in_consultation'].includes(checkin.status)) {
        throw new ApiError(409, `Today's check-in is already ${checkin.status.replace('_', ' ')}. Please contact reception.`);
      }
      if (purpose) {
        await connection.query('UPDATE checkins SET purpose = ? WHERE id = ?', [purpose, checkin.id]);
        checkin.purpose = purpose;
      }
    } else {
      const [insertResult] = await connection.query(
        `INSERT INTO checkins
         (uuid, patient_id, appointment_id, checkin_time, checkin_date, purpose, status, qr_token)
         VALUES (?, ?, ?, ?, ?, ?, 'waiting', ?)`,
        [
          randomUUID(), patient.id, todayAppointments[0]?.id || null, checkinTime, today,
          purpose || todayAppointments[0]?.type || 'visit', null,
        ]
      );
      const [created] = await connection.query('SELECT * FROM checkins WHERE id = ?', [insertResult.insertId]);
      checkin = created[0];
    }

    const [positionRows] = await connection.query(
      `SELECT COUNT(*) AS count FROM checkins
       WHERE checkin_date = ? AND status IN ('waiting', 'in_consultation') AND id <= ?`,
      [today, checkin.id]
    );
    return {
      checkin,
      todayAppointments,
      queuePosition: Number(positionRows[0].count),
    };
  });

  const { checkin, todayAppointments, queuePosition } = result;
  // This endpoint is intentionally usable at a public check-in kiosk. Do not
  // return patient identifiers, demographics, or appointment/clinical details:
  // the identifier used for check-in (such as an MRN) is not an authentication
  // secret and may be visible to other people at reception.
  res.json({
    success: true,
    checked_in: true,
    queue_position: queuePosition,
    status: checkin.status,
    message: 'Check-in successful. Please wait for a staff member to assist you.',
  });
}));

router.put('/checkins/:id/status', authenticate, authorize('admin', 'doctor', 'nurse', 'receptionist'), asyncHandler(async (req, res) => {
  const id = parseInteger(req.params.id, 'id', { min: 1 });
  const status = req.body?.status;
  if (!['waiting', 'in_consultation', 'completed', 'no_show', 'cancelled'].includes(status)) {
    throw new ApiError(400, 'Invalid check-in status');
  }
  await withTransaction(pool, async connection => {
    const [rows] = await connection.query('SELECT status FROM checkins WHERE id = ?', [id]);
    if (rows.length === 0) throw new ApiError(404, 'Check-in not found');

    const currentStatus = rows[0].status;
    if (status !== currentStatus && !CHECKIN_TRANSITIONS[currentStatus]?.has(status)) {
      throw new ApiError(409, `Cannot transition check-in from ${currentStatus} to ${status}`);
    }

    const [updateResult] = await connection.query(
      'UPDATE checkins SET status = ? WHERE id = ? AND status = ?',
      [status, id, currentStatus]
    );
    if (updateResult.affectedRows === 0) {
      throw new ApiError(409, 'Check-in status changed while applying the transition. Please retry.');
    }
  });
  res.json({ message: 'Check-in status updated', id, status });
}));

router.get('/me', authenticatePortal, asyncHandler(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT id, uuid, mrn, first_name, last_name, date_of_birth, gender, phone, email,
            blood_type, insurance_provider, insurance_number, allergies, chronic_conditions, address
     FROM patients WHERE id = ?`,
    [req.patient.id]
  );
  const hospitalToday = zonedDate();
  const [todayCheckins] = await pool.query(
    'SELECT * FROM checkins WHERE patient_id = ? AND checkin_date = ? ORDER BY id DESC LIMIT 1',
    [req.patient.id, hospitalToday]
  );
  const [aheadRows] = await pool.query(
    `SELECT COUNT(*) as count FROM checkins
     WHERE checkin_date = ? AND status IN ('waiting','in_consultation') AND id < ?`,
    [hospitalToday, todayCheckins[0]?.id || 0]
  );
  res.json({
    patient: rows[0],
    checkin: todayCheckins[0] || null,
    ahead_in_queue: aheadRows[0].count,
    payments_enabled: paymentsEnabled(),
    // Mobile money settles against a real provider rather than a stand-in, so
    // it carries its own gate and is advertised separately. This is the same
    // public config staff see: the provider name and network list, no secret.
    mobile_money: mobileMoneyPublicConfig(),
  });
}));

router.get('/appointments', authenticatePortal, asyncHandler(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT a.id, a.appointment_date, a.appointment_time, a.type, a.status, a.reason, a.notes,
            CONCAT(u.first_name, ' ', u.last_name) AS doctor_name,
            d.name || '' AS specialty
     FROM appointments a JOIN users u ON a.doctor_id = u.id
     LEFT JOIN doctor_profiles dp ON u.id = dp.user_id
     LEFT JOIN specialties d ON dp.specialty_id = d.id
     WHERE a.patient_id = ? ORDER BY a.appointment_date DESC, a.appointment_time DESC LIMIT 30`,
    [req.patient.id]
  );
  res.json({ appointments: rows });
}));

router.get('/lab-results', authenticatePortal, asyncHandler(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT lo.order_number, lo.order_date, lo.status, lo.priority,
            li.result_value, li.result_unit, li.reference_range, li.is_abnormal, li.result_date,
            lt.name AS test_name
     FROM lab_orders lo JOIN lab_order_items li ON li.lab_order_id = lo.id
     JOIN lab_tests lt ON lt.id = li.lab_test_id
     WHERE lo.patient_id = ? AND lo.status = 'completed'
     ORDER BY lo.order_date DESC LIMIT 40`,
    [req.patient.id]
  );
  res.json({ results: rows });
}));

router.get('/prescriptions', authenticatePortal, asyncHandler(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT pr.prescription_number, pr.prescribed_date, pr.status,
            CONCAT(u.first_name, ' ', u.last_name) AS doctor_name,
            pi.dosage, pi.frequency, pi.duration, pi.quantity,
            COALESCE(pi.dispensed_quantity, 0) AS dispensed_quantity,
            pi.quantity - COALESCE(pi.dispensed_quantity, 0) AS remaining_quantity,
            pi.instructions, pi.dispensed, m.name AS medicine_name
     FROM prescriptions pr JOIN users u ON pr.doctor_id = u.id
     LEFT JOIN prescription_items pi ON pi.prescription_id = pr.id
     LEFT JOIN medicines m ON m.id = pi.medicine_id
     WHERE pr.patient_id = ? ORDER BY pr.prescribed_date DESC LIMIT 40`,
    [req.patient.id]
  );
  res.json({ prescriptions: rows });
}));

router.get('/bills', authenticatePortal, asyncHandler(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT b.id, b.bill_number, b.total_amount, b.discount, b.tax, b.net_amount,
            b.paid_amount, b.payment_status, b.payment_method, b.due_date, b.created_at,
            b.insurance_claim_amount, b.patient_payable_amount, b.insurer_id, i.name AS insurer_name
     FROM bills b LEFT JOIN insurers i ON i.id = b.insurer_id
     WHERE b.patient_id = ? ORDER BY b.created_at DESC LIMIT 30`,
    [req.patient.id]
  );
  // What this patient still owes themselves: their own share less what they
  // have paid. The insurer's share is not theirs to pay.
  const bills = [];
  for (const row of rows) {
    const balance = await patientBalance(pool, row);
    bills.push({ ...row, patient_balance: Math.max(balance.outstanding, 0) });
  }
  res.json({ bills });
}));

router.post('/bills/:id/pay', authenticatePortal, asyncHandler(async (req, res) => {
  const id = parseInteger(req.params.id, 'id', { min: 1 });
  const paymentMethod = req.body?.payment_method || 'card';
  if (!isPaymentMethod(paymentMethod)) throw new ApiError(400, 'Invalid payment method');
  if (paymentMethod === MOBILE_MONEY_METHOD || !paymentsEnabled()) {
    throw new ApiError(503, 'Payments are processed at the cashier. Please pay in person.');
  }
  throw new ApiError(503, 'Payments are processed at the cashier. Please pay in person.');
}));

module.exports = router;
