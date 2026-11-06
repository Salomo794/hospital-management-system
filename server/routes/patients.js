const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const pool = require('../config/database');
const { authenticate, authorize } = require('../middleware/auth');
const { validatePatient } = require('../middleware/validation');
const { ApiError, asyncHandler, getPagination, isDateOnly, parseInteger } = require('../utils/http');
const ids = require('../utils/ids');
const { randomUUID, generateMrn, generatePortalPin } = ids;
const { recordAudit, pick } = require('../utils/audit');
const { readPatientData, readPatientDataInBulk, writePatientData } = require('../middleware/rateLimit');

const CLINICAL_ROLES = ['admin', 'receptionist', 'doctor', 'nurse'];
const GENDERS = ['male', 'female', 'other'];
const BLOOD_TYPES = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
const PATIENT_STATUSES = ['active', 'inactive', 'deceased'];

// A patient's insurer is a link to the insurers table, not free text, so that
// bills can be split and claims raised against a real record. The provider name
// is still written to patients.insurance_provider alongside it: the portal, the
// AI assistant and any older report read that column, and keeping the two in
// step means none of them has to change.
async function requireInsurer(insurerId, { currentInsurerId = null } = {}) {
  const [rows] = await pool.query('SELECT id, name, is_active FROM insurers WHERE id = ?', [insurerId]);
  if (rows.length === 0) throw new ApiError(400, 'Insurer not found');
  // An inactive insurer can stay on a patient who already has it, but cannot be
  // newly chosen: it has been switched off because its terms are not confirmed.
  if (Number(rows[0].is_active) !== 1 && Number(insurerId) !== Number(currentInsurerId)) {
    throw new ApiError(400, `${rows[0].name} is not active. An administrator must activate it first.`);
  }
  return rows[0];
}

function readInsurerId(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) throw new ApiError(400, 'insurer_id must be a positive integer');
  return parsed;
}

function withoutPortalPin(patient) {
  const { portal_pin, portal_session_version, ...safePatient } = patient;
  return {
    ...safePatient,
    portal_pin_provisioned: !!portal_pin,
  };
}

// A 4-digit access code has only 10,000 possible values, so a clash is an
// expected outcome as the table fills rather than a broken random source. Detect
// it so the insert can be retried with a fresh code.
function isAccessCodeConflict(error) {
  const message = String(error?.message || '');
  // MySQL words it "Duplicate entry '1234' for key 'patients.access_code'" (older
  // versions name the index without the table prefix); the first form is SQLite's.
  return /UNIQUE constraint failed: patients\.access_code/i.test(message)
    || (error?.code === 'ER_DUP_ENTRY' && /for key '(?:patients\.)?access_code'/i.test(message));
}

function validatePatientUpdates(body, currentRole) {
  const allowed = [
    'first_name', 'last_name', 'date_of_birth', 'gender', 'blood_type',
    'phone', 'email', 'address', 'emergency_contact_name', 'emergency_contact_phone',
    'insurance_provider', 'insurance_number', 'insurer_id', 'insurance_policy_holder',
    'insurance_expiry_date', 'allergies', 'chronic_conditions', 'status',
  ];
  const updates = {};
  for (const field of allowed) {
    if (body[field] === undefined) continue;
    const value = typeof body[field] === 'string' ? body[field].trim() : body[field];
    if (field === 'insurer_id') {
      updates.insurer_id = readInsurerId(value);
      continue;
    }
    if (field === 'insurance_expiry_date' && value && !isDateOnly(value)) {
      throw new ApiError(400, 'insurance_expiry_date must use YYYY-MM-DD');
    }
    if (['first_name', 'last_name'].includes(field) && !value) {
      throw new ApiError(400, `${field} cannot be empty`);
    }
    if (field === 'date_of_birth' && (!isDateOnly(value) || value > new Date().toISOString().slice(0, 10))) {
      throw new ApiError(400, 'date_of_birth must be a valid date that is not in the future');
    }
    if (field === 'gender' && !GENDERS.includes(value)) throw new ApiError(400, 'Invalid gender');
    if (field === 'blood_type' && value && !BLOOD_TYPES.includes(value)) throw new ApiError(400, 'Invalid blood type');
    if (field === 'email' && value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
      throw new ApiError(400, 'Invalid email address');
    }
    if (field === 'status') {
      if (!['admin', 'receptionist'].includes(currentRole)) {
        throw new ApiError(403, 'Only administrators or receptionists can change patient status.');
      }
      if (!PATIENT_STATUSES.includes(value)) throw new ApiError(400, 'Invalid patient status');
    }
    updates[field] = value || null;
  }
  if (Object.keys(updates).length === 0) throw new ApiError(400, 'No fields to update');
  return updates;
}

router.get('/', authenticate, authorize(...CLINICAL_ROLES), readPatientDataInBulk, asyncHandler(async (req, res) => {
  const { page, limit, offset } = getPagination(req.query);
  const { search, status } = req.query;
  if (status && !PATIENT_STATUSES.includes(status)) throw new ApiError(400, 'Invalid patient status');

  let where = 'WHERE 1=1';
  const params = [];
  if (search) {
    where += ' AND (first_name LIKE ? OR last_name LIKE ? OR mrn LIKE ? OR phone LIKE ? OR email LIKE ? OR access_code LIKE ?)';
    const term = `%${String(search).trim().slice(0, 100)}%`;
    params.push(term, term, term, term, term, term);
  }
  if (status) {
    where += ' AND status = ?';
    params.push(status);
  }

  const [countRows] = await pool.query(`SELECT COUNT(*) as total FROM patients ${where}`, params);
  const [rows] = await pool.query(
    `SELECT * FROM patients ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  res.json({
    patients: rows.map(withoutPortalPin),
    total: countRows[0].total,
    page,
    limit,
  });
}));

router.get('/lookup/:code', authenticate, authorize(...CLINICAL_ROLES), readPatientDataInBulk, asyncHandler(async (req, res) => {
  const code = String(req.params.code || '').trim().toUpperCase();
  if (!code || code.length > 40) throw new ApiError(400, 'A valid access code is required');
  const [rows] = await pool.query(
    `SELECT p.*,
            (SELECT COUNT(*) FROM appointments WHERE patient_id = p.id) as total_appointments,
            (SELECT COUNT(*) FROM medical_records WHERE patient_id = p.id) as total_records,
            (SELECT COUNT(*) FROM prescriptions WHERE patient_id = p.id) as total_prescriptions
     FROM patients p WHERE UPPER(p.access_code) = ? AND p.status = 'active'`,
    [code]
  );
  if (rows.length === 0) throw new ApiError(404, 'No active patient found for this access code');
  res.json({ patient: withoutPortalPin(rows[0]) });
}));

router.get('/:id', authenticate, authorize(...CLINICAL_ROLES), readPatientData, asyncHandler(async (req, res) => {
  const id = parseInteger(req.params.id, 'id', { min: 1 });
  const [rows] = await pool.query('SELECT * FROM patients WHERE id = ?', [id]);
  if (rows.length === 0) throw new ApiError(404, 'Patient not found');
  // Reading a chart is an access event in its own right. Without this, someone
  // browsing patient records leaves no trace at all, which is exactly the thing
  // an access log exists to detect. Only the identity of the record is stored -
  // no clinical values - so the log does not become a second copy of the PHI.
  await recordAudit({
    req,
    action: 'patient.record.viewed',
    table: 'patients',
    recordId: id,
    summary: `${req.user.role} opened the record for ${rows[0].mrn}`,
  });
  res.json(withoutPortalPin(rows[0]));
}));

router.post('/', authenticate, authorize(...CLINICAL_ROLES), writePatientData, validatePatient, asyncHandler(async (req, res) => {
  const {
    first_name, last_name, date_of_birth, gender, blood_type, phone, email, address,
    emergency_contact_name, emergency_contact_phone, insurance_number,
    insurance_policy_holder, allergies, chronic_conditions,
  } = req.body;
  let { insurance_provider } = req.body;
  const insurerId = readInsurerId(req.body.insurer_id) ?? null;
  const insuranceExpiry = req.body.insurance_expiry_date ? String(req.body.insurance_expiry_date).trim() : null;
  if (insuranceExpiry && !isDateOnly(insuranceExpiry)) throw new ApiError(400, 'insurance_expiry_date must use YYYY-MM-DD');
  if (insurerId) {
    const insurer = await requireInsurer(insurerId);
    insurance_provider = insurer.name;
  }

  const uuid = randomUUID();
  const mrn = generateMrn();
  const plainPin = generatePortalPin();
  const hashedPin = await bcrypt.hash(plainPin, 12);

  // Draw a 4-digit access code and insert it. Because the space is small, the
  // UNIQUE constraint - not the draw - is what guarantees uniqueness: on a clash
  // the code is redrawn and the insert retried.
  const maxAccessCodeAttempts = 50;
  let result;
  for (let attempt = 0; attempt < maxAccessCodeAttempts; attempt += 1) {
    const accessCode = ids.generateAccessCode();
    try {
      [result] = await pool.query(
        `INSERT INTO patients
          (uuid, mrn, access_code, portal_pin, first_name, last_name, date_of_birth, gender, blood_type,
           phone, email, address, emergency_contact_name, emergency_contact_phone,
           insurance_provider, insurance_number, insurer_id, insurance_policy_holder, insurance_expiry_date,
           allergies, chronic_conditions)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          uuid, mrn, accessCode, hashedPin, first_name.trim(), last_name.trim(), date_of_birth, gender,
          blood_type || null, phone || null, email || null, address || null,
          emergency_contact_name || null, emergency_contact_phone || null,
          insurance_provider || null, insurance_number || null, insurerId,
          insurance_policy_holder ? String(insurance_policy_holder).trim() || null : null, insuranceExpiry,
          allergies || null, chronic_conditions || null,
        ]
      );
      break;
    } catch (error) {
      if (!isAccessCodeConflict(error)) throw error;
      if (attempt < maxAccessCodeAttempts - 1) continue;
      throw new ApiError(503, 'All 4-digit patient access codes are in use; a longer code format is required.');
    }
  }
  const [newPatient] = await pool.query('SELECT * FROM patients WHERE id = ?', [result.insertId]);
  await recordAudit({
    req,
    action: 'patient.created',
    table: 'patients',
    recordId: result.insertId,
    summary: `Registered ${newPatient[0].mrn}`,
    after: pick(newPatient[0], ['mrn', 'first_name', 'last_name', 'date_of_birth', 'gender', 'status']),
  });
  res.status(201).json({ patient: withoutPortalPin(newPatient[0]), plain_pin: plainPin });
}));

router.post('/:id/portal-pin', authenticate, authorize('admin', 'receptionist'), writePatientData, asyncHandler(async (req, res) => {
  const id = parseInteger(req.params.id, 'id', { min: 1 });
  const [patient] = await pool.query('SELECT id FROM patients WHERE id = ? AND status = ?', [id, 'active']);
  if (patient.length === 0) throw new ApiError(404, 'Active patient not found');
  const plainPin = generatePortalPin();
  const hashedPin = await bcrypt.hash(plainPin, 12);
  await pool.query(
    `UPDATE patients
     SET portal_pin = ?, portal_session_version = portal_session_version + 1
     WHERE id = ?`,
    [hashedPin, id]
  );
  // The new PIN is deliberately excluded: it is a live credential and must not
  // be written to the audit log, which admins can read.
  await recordAudit({
    req,
    action: 'patient.portal_pin.reset',
    table: 'patients',
    recordId: id,
    summary: 'Portal PIN reset; existing portal sessions revoked',
  });
  res.json({ message: 'Portal PIN reset successfully', plain_pin: plainPin });
}));

router.put('/:id', authenticate, authorize(...CLINICAL_ROLES), writePatientData, asyncHandler(async (req, res) => {
  const id = parseInteger(req.params.id, 'id', { min: 1 });
  const [existing] = await pool.query('SELECT * FROM patients WHERE id = ?', [id]);
  if (existing.length === 0) throw new ApiError(404, 'Patient not found');
  const updates = validatePatientUpdates(req.body, req.user.role);
  if (updates.insurer_id !== undefined) {
    if (updates.insurer_id === null) {
      // Unlinking clears the provider name too, unless the caller supplied one.
      if (updates.insurance_provider === undefined) updates.insurance_provider = null;
    } else {
      const insurer = await requireInsurer(updates.insurer_id, { currentInsurerId: existing[0].insurer_id });
      updates.insurance_provider = insurer.name;
    }
  }
  const fields = Object.keys(updates);
  const values = fields.map(field => updates[field]);
  values.push(id);
  await pool.query(`UPDATE patients SET ${fields.map(field => `${field} = ?`).join(', ')} WHERE id = ?`, values);
  const [updated] = await pool.query('SELECT * FROM patients WHERE id = ?', [id]);
  await recordAudit({
    req,
    action: 'patient.updated',
    table: 'patients',
    recordId: id,
    summary: `Updated ${fields.join(', ')}`,
    before: pick(existing[0], fields),
    after: pick(updated[0], fields),
  });
  res.json(withoutPortalPin(updated[0]));
}));

router.delete('/:id', authenticate, authorize('admin', 'receptionist'), writePatientData, asyncHandler(async (req, res) => {
  const id = parseInteger(req.params.id, 'id', { min: 1 });
  const [existing] = await pool.query('SELECT id, status FROM patients WHERE id = ?', [id]);
  if (existing.length === 0) throw new ApiError(404, 'Patient not found');
  const [result] = await pool.query("UPDATE patients SET status = 'inactive' WHERE id = ?", [id]);
  if (result.affectedRows === 0) throw new ApiError(404, 'Patient not found');
  await recordAudit({
    req,
    action: 'patient.deactivated',
    table: 'patients',
    recordId: id,
    summary: `Patient deactivated (was ${existing[0].status})`,
    before: pick(existing[0], ['status']),
    after: { status: 'inactive' },
  });
  res.json({ message: 'Patient deactivated' });
}));

router.get('/:id/history', authenticate, authorize(...CLINICAL_ROLES), readPatientDataInBulk, asyncHandler(async (req, res) => {
  const id = parseInteger(req.params.id, 'id', { min: 1 });
  const [patient] = await pool.query('SELECT id FROM patients WHERE id = ?', [id]);
  if (patient.length === 0) throw new ApiError(404, 'Patient not found');

  const [appointments] = await pool.query(
    `SELECT a.*, u.first_name as doctor_first_name, u.last_name as doctor_last_name
     FROM appointments a JOIN users u ON a.doctor_id = u.id
     WHERE a.patient_id = ? ORDER BY a.appointment_date DESC`,
    [id]
  );
  const [records] = await pool.query(
    `SELECT mr.*, u.first_name as doctor_first_name, u.last_name as doctor_last_name
     FROM medical_records mr JOIN users u ON mr.doctor_id = u.id
     WHERE mr.patient_id = ? ORDER BY mr.record_date DESC`,
    [id]
  );
  const [prescriptions] = await pool.query(
    `SELECT p.*, u.first_name as doctor_first_name, u.last_name as doctor_last_name
     FROM prescriptions p JOIN users u ON p.doctor_id = u.id
     WHERE p.patient_id = ? ORDER BY p.prescribed_date DESC`,
    [id]
  );
  const [bills] = await pool.query(
    `SELECT id, uuid, bill_number, total_amount, discount, tax, net_amount, paid_amount,
            payment_status, due_date, created_at
     FROM bills WHERE patient_id = ? ORDER BY created_at DESC`,
    [id]
  );
  // The history view pulls the chart, prescriptions and bills in one request,
  // so it is the single most revealing read in the system and is logged on its
  // own action rather than looking like an ordinary record open.
  await recordAudit({
    req,
    action: 'patient.history.viewed',
    table: 'patients',
    recordId: id,
    summary: `${req.user.role} opened the clinical history for patient ${id}`,
  });
  res.json({ appointments, medical_records: records, prescriptions, bills });
}));

module.exports = router;
