const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { authenticate, authorize } = require('../middleware/auth');
const {
  ApiError, asyncHandler, getPagination, parseFiniteNumber, parseInteger, withTransaction,
} = require('../utils/http');
const { randomUUID, generateRecordNumber } = require('../utils/ids');
const { COMPLETED_PAYMENT_STATUS } = require('../config/paymentMethods');
const { recordAudit } = require('../utils/audit');
const { money, recalculateBillPayment } = require('../utils/bills');
const { CLAIM_STATUSES, canTransition } = require('../utils/insurance');
const { CLAIM_ROLES } = require('../config/insuranceRoles');
const { readPatientData, readPatientDataInBulk, writePatientData } = require('../middleware/rateLimit');
const { zonedDate } = require('../config/time');
const { toCsv } = require('../utils/csv');
const { claimsBatchPdf } = require('../utils/pdf');

// What the insurer still owes the hospital on a claim, in SQL, so the list, the
// report and the dashboard all use one definition:
//   submitted                       the whole claimed amount, awaiting a decision
//   approved / partially_approved   the approved amount not yet paid
//   anything else                   nothing (a draft has not been sent, a
//                                   rejected claim is disputed, a paid one is settled)
const OWED_SQL = `CASE
  WHEN c.status = 'submitted' THEN c.amount_claimed
  WHEN c.status IN ('approved','partially_approved') THEN GREATEST(COALESCE(c.amount_approved, 0) - c.amount_paid, 0)
  WHEN c.status = 'paid' THEN GREATEST(COALESCE(c.amount_approved, 0) - c.amount_paid, 0)
  ELSE 0 END`;

const CLAIM_SELECT = `
  SELECT c.*, ${OWED_SQL} AS amount_owed,
         i.name AS insurer_name, i.code AS insurer_code,
         b.bill_number, b.net_amount AS bill_net_amount, b.insurance_claim_amount,
         b.patient_payable_amount, b.insurance_writeoff_amount, b.created_at AS bill_date,
         p.first_name AS patient_first_name, p.last_name AS patient_last_name, p.mrn,
         p.insurance_number AS member_number
  FROM claims c
  JOIN insurers i ON i.id = c.insurer_id
  JOIN bills b ON b.id = c.bill_id
  JOIN patients p ON p.id = c.patient_id`;

function claimFilters(query) {
  let where = ' WHERE 1=1';
  const params = [];
  if (query.status) {
    if (!CLAIM_STATUSES.includes(query.status)) throw new ApiError(400, `status must be one of: ${CLAIM_STATUSES.join(', ')}`);
    where += ' AND c.status = ?';
    params.push(query.status);
  }
  if (query.insurer_id) {
    where += ' AND c.insurer_id = ?';
    params.push(parseInteger(query.insurer_id, 'insurer_id', { min: 1 }));
  }
  if (query.search) {
    const term = `%${String(query.search).trim().replace(/[\\%_]/g, m => `\\${m}`)}%`;
    where += ` AND (c.claim_number LIKE ? OR b.bill_number LIKE ? OR p.first_name LIKE ? OR p.last_name LIKE ? OR p.mrn LIKE ?
               OR p.insurance_number LIKE ? OR c.external_reference LIKE ?)`;
    params.push(term, term, term, term, term, term, term);
  }
  return { where, params };
}

async function insertInsurerPayment(connection, claim, amount, userId) {
  const paymentNumber = generateRecordNumber('PAY-INS');
  const [payment] = await connection.query(
    `INSERT INTO payments
     (uuid, payment_number, bill_id, patient_id, amount, payment_method, status,
      transaction_reference, received_by, notes, completed_at)
     VALUES (?,?,?,?,?,'insurance',?,?,?,?,?)`,
    [
      randomUUID(), paymentNumber, claim.bill_id, claim.patient_id, amount, COMPLETED_PAYMENT_STATUS,
      `claim:${claim.claim_number}:${paymentNumber}`, userId, `Insurer payment for claim ${claim.claim_number}`, new Date(),
    ]
  );
  await recalculateBillPayment(connection, claim.bill_id);
  return payment.insertId;
}

router.get('/', authenticate, authorize(...CLAIM_ROLES), readPatientDataInBulk, asyncHandler(async (req, res) => {
  const { page, limit, offset } = getPagination(req.query);
  const { where, params } = claimFilters(req.query);
  const [[{ total }]] = await pool.query(
    `SELECT COUNT(*) AS total FROM claims c JOIN bills b ON b.id = c.bill_id JOIN patients p ON p.id = c.patient_id${where}`,
    params
  );
  const [claims] = await pool.query(
    `${CLAIM_SELECT}${where} ORDER BY c.created_at DESC, c.id DESC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  res.json({ claims, pagination: { page, limit, total: Number(total), pages: Math.ceil(Number(total) / limit) } });
}));

// Totals per status, for the tabs on the Claims screen.
router.get('/summary', authenticate, authorize(...CLAIM_ROLES), asyncHandler(async (req, res) => {
  const [rows] = await pool.query(
    `SELECT c.status, COUNT(*) AS count, COALESCE(SUM(c.amount_claimed), 0) AS claimed,
            COALESCE(SUM(${OWED_SQL}), 0) AS owed
     FROM claims c GROUP BY c.status`
  );
  const byStatus = Object.fromEntries(CLAIM_STATUSES.map(status => [status, { count: 0, claimed: 0, owed: 0 }]));
  for (const row of rows) {
    byStatus[row.status] = { count: Number(row.count), claimed: Number(row.claimed), owed: Number(row.owed) };
  }
  res.json({ by_status: byStatus, total_owed: money(Object.values(byStatus).reduce((sum, s) => sum + s.owed, 0)) });
}));

// "Insurers owe us": what each insurer still has to pay, aged from the day the
// claim was sent (or created, for a draft that was never sent), plus claims that
// were rejected and the shortfall on claims paid for less than they asked.
router.get('/report', authenticate, authorize(...CLAIM_ROLES), asyncHandler(async (req, res) => {
  const today = zonedDate();
  const [rows] = await pool.query(
    `SELECT i.id AS insurer_id, i.name AS insurer_name,
            SUM(CASE WHEN c.status IN ('submitted','approved','partially_approved')
                       OR (c.status = 'paid' AND ${OWED_SQL} > 0) THEN 1 ELSE 0 END) AS open_claims,
            COALESCE(SUM(${OWED_SQL}), 0) AS owed,
            COALESCE(SUM(CASE WHEN ${OWED_SQL} > 0 AND age_days <= 30 THEN ${OWED_SQL} ELSE 0 END), 0) AS bucket_0_30,
            COALESCE(SUM(CASE WHEN ${OWED_SQL} > 0 AND age_days BETWEEN 31 AND 60 THEN ${OWED_SQL} ELSE 0 END), 0) AS bucket_31_60,
            COALESCE(SUM(CASE WHEN ${OWED_SQL} > 0 AND age_days BETWEEN 61 AND 90 THEN ${OWED_SQL} ELSE 0 END), 0) AS bucket_61_90,
            COALESCE(SUM(CASE WHEN ${OWED_SQL} > 0 AND age_days > 90 THEN ${OWED_SQL} ELSE 0 END), 0) AS bucket_90_plus,
            SUM(CASE WHEN c.status = 'draft' THEN 1 ELSE 0 END) AS draft_claims,
            COALESCE(SUM(CASE WHEN c.status = 'draft' THEN c.amount_claimed ELSE 0 END), 0) AS draft_amount,
            SUM(CASE WHEN c.status = 'rejected' THEN 1 ELSE 0 END) AS rejected_claims,
            COALESCE(SUM(CASE WHEN c.status = 'rejected' THEN c.amount_claimed ELSE 0 END), 0) AS rejected_amount,
            COALESCE(SUM(CASE WHEN c.status = 'paid' AND c.amount_paid >= COALESCE(c.amount_approved, 0)
                                AND c.shortfall_resolution IS NULL
                              THEN GREATEST(c.amount_claimed - COALESCE(c.amount_approved, 0), 0) ELSE 0 END), 0) AS shortfall
     FROM (
       SELECT claims.*, GREATEST(DATEDIFF(?, DATE(COALESCE(submitted_at, created_at))), 0) AS age_days FROM claims
     ) c
     JOIN insurers i ON i.id = c.insurer_id
     GROUP BY i.id, i.name
     HAVING COUNT(*) > 0
     ORDER BY owed DESC, i.name`,
    [today]
  );
  const insurers = rows.map(row => ({
    insurer_id: row.insurer_id,
    insurer_name: row.insurer_name,
    open_claims: Number(row.open_claims),
    owed: money(row.owed),
    ageing: {
      '0-30': money(row.bucket_0_30),
      '31-60': money(row.bucket_31_60),
      '61-90': money(row.bucket_61_90),
      '90+': money(row.bucket_90_plus),
    },
    draft_claims: Number(row.draft_claims),
    draft_amount: money(row.draft_amount),
    rejected_claims: Number(row.rejected_claims),
    rejected_amount: money(row.rejected_amount),
    shortfall: money(row.shortfall),
  }));
  const sum = pick => money(insurers.reduce((total, insurer) => total + pick(insurer), 0));
  res.json({
    as_of: today,
    insurers,
    totals: {
      owed: sum(i => i.owed),
      ageing: {
        '0-30': sum(i => i.ageing['0-30']),
        '31-60': sum(i => i.ageing['31-60']),
        '61-90': sum(i => i.ageing['61-90']),
        '90+': sum(i => i.ageing['90+']),
      },
      draft_amount: sum(i => i.draft_amount),
      rejected_amount: sum(i => i.rejected_amount),
      shortfall: sum(i => i.shortfall),
    },
  });
}));

// A batch for one insurer, ready to send. Defaults to the claims still to be
// submitted (drafts); pass ?status= to export another set, for example the
// submitted ones to chase.
router.get('/export', authenticate, authorize(...CLAIM_ROLES), readPatientDataInBulk, asyncHandler(async (req, res) => {
  if (!req.query.insurer_id) throw new ApiError(400, 'insurer_id is required: a batch is exported for one insurer at a time');
  const query = { ...req.query, status: req.query.status || 'draft' };
  const { where, params } = claimFilters(query);
  const [insurer] = await pool.query('SELECT name, code FROM insurers WHERE id = ?', [parseInteger(req.query.insurer_id, 'insurer_id', { min: 1 })]);
  if (insurer.length === 0) throw new ApiError(404, 'Insurer not found');
  const [claims] = await pool.query(`${CLAIM_SELECT}${where} ORDER BY b.created_at, c.id LIMIT 5000`, params);
  const rows = claims.map(claim => ({
    ...claim,
    patient_name: `${claim.patient_first_name} ${claim.patient_last_name}`.trim(),
    bill_date: claim.bill_date ? new Date(claim.bill_date).toISOString().slice(0, 10) : '',
    amount_claimed: Number(claim.amount_claimed),
    bill_net_amount: Number(claim.bill_net_amount),
  }));
  const columns = [
    { key: 'claim_number', label: 'Claim number' },
    { key: 'bill_number', label: 'Bill number' },
    { key: 'bill_date', label: 'Bill date' },
    { key: 'mrn', label: 'MRN' },
    { key: 'patient_name', label: 'Patient' },
    { key: 'member_number', label: 'Member number' },
    { key: 'bill_net_amount', label: 'Bill total' },
    { key: 'amount_claimed', label: 'Amount claimed' },
    { key: 'status', label: 'Status' },
    { key: 'external_reference', label: 'Insurer reference' },
  ];
  const slug = String(insurer[0].code || insurer[0].name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  // CSV (default) or PDF depending on ?format=
  if (req.query.format === 'pdf') {
    const buf = await claimsBatchPdf({
      insurerName: insurer[0].name,
      status: query.status,
      date: zonedDate(),
      rows,
    });
    res.set('Content-Type', 'application/pdf');
    res.set('Content-Disposition', `attachment; filename="claims-${slug}-${query.status}-${zonedDate()}.pdf"`);
    res.set('Cache-Control', 'no-store');
    return res.send(buf);
  }
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="claims-${slug}-${query.status}-${zonedDate()}.csv"`);
  res.set('Cache-Control', 'no-store');
  res.send(toCsv(columns, rows));
}));

router.get('/:id', authenticate, authorize(...CLAIM_ROLES), readPatientData, asyncHandler(async (req, res) => {
  const id = parseInteger(req.params.id, 'id', { min: 1 });
  const [claims] = await pool.query(`${CLAIM_SELECT} WHERE c.id = ?`, [id]);
  if (claims.length === 0) throw new ApiError(404, 'Claim not found');
  const [events] = await pool.query(
    `SELECT e.*, u.first_name AS user_first_name, u.last_name AS user_last_name
     FROM claim_events e LEFT JOIN users u ON u.id = e.user_id
     WHERE e.claim_id = ? ORDER BY e.id`,
    [id]
  );
  const [items] = await pool.query('SELECT * FROM bill_items WHERE bill_id = ? ORDER BY id', [claims[0].bill_id]);
  res.json({ ...claims[0], events, items });
}));

function optionalText(value, name, max = 500) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  if (text.length > max) throw new ApiError(400, `${name} must be at most ${max} characters`);
  return text || null;
}

// Moves a claim along its lifecycle. Every change is validated against the
// allowed transitions, recorded in claim_events (who, when, what), and audited.
// Marking a claim paid is also what records the insurer's money against the
// bill, so the two can never disagree.
router.post('/:id/transition', authenticate, authorize(...CLAIM_ROLES), writePatientData, asyncHandler(async (req, res) => {
  const id = parseInteger(req.params.id, 'id', { min: 1 });
  const target = req.body?.status;
  if (!CLAIM_STATUSES.includes(target)) throw new ApiError(400, `status must be one of: ${CLAIM_STATUSES.join(', ')}`);
  const note = optionalText(req.body?.note, 'note');
  const reference = optionalText(req.body?.external_reference, 'external_reference', 255);

  const result = await withTransaction(pool, async connection => {
    // Locked for the duration, so two people pressing "paid" at once cannot
    // both record the insurer's payment.
    const [rows] = await connection.query('SELECT * FROM claims WHERE id = ? FOR UPDATE', [id]);
    if (rows.length === 0) throw new ApiError(404, 'Claim not found');
    const claim = rows[0];
    if (!canTransition(claim.status, target)) {
      throw new ApiError(409, `A ${claim.status.replace('_', ' ')} claim cannot be changed to ${target.replace('_', ' ')}`);
    }
    if (target === 'submitted' && claim.shortfall_resolution) {
      throw new ApiError(409, 'A claim with a resolved shortfall cannot be resubmitted');
    }
    const [bills] = await connection.query('SELECT payment_status FROM bills WHERE id = ?', [claim.bill_id]);
    if (bills[0]?.payment_status === 'cancelled') throw new ApiError(409, 'The bill for this claim is cancelled');

    const claimed = money(claim.amount_claimed);
    const changes = { status: target };
    let eventAmount = null;
    let paymentId = null;

    if (target === 'submitted') {
      changes.submitted_at = new Date();
      changes.decided_at = null;
      changes.rejection_reason = null;
      changes.amount_approved = null;
      if (reference) changes.external_reference = reference;
    } else if (target === 'approved') {
      if (req.body?.amount_approved !== undefined && req.body.amount_approved !== null && req.body.amount_approved !== ''
        && money(parseFiniteNumber(req.body.amount_approved, 'amount_approved', { min: 0 })) !== claimed) {
        throw new ApiError(400, 'To approve a different amount, use partially_approved');
      }
      changes.amount_approved = claimed;
      changes.decided_at = new Date();
      eventAmount = claimed;
    } else if (target === 'partially_approved') {
      const approved = money(parseFiniteNumber(req.body?.amount_approved, 'amount_approved', { min: 0.01 }));
      if (approved >= claimed) throw new ApiError(400, `amount_approved must be less than the amount claimed (${claimed}); use approved for the full amount`);
      changes.amount_approved = approved;
      changes.decided_at = new Date();
      eventAmount = approved;
    } else if (target === 'rejected') {
      const reason = optionalText(req.body?.rejection_reason, 'rejection_reason');
      if (!reason) throw new ApiError(400, 'rejection_reason is required when rejecting a claim');
      changes.rejection_reason = reason;
      changes.decided_at = new Date();
      eventAmount = claimed;
    } else if (target === 'paid') {
      const approved = money(claim.amount_approved);
      const remaining = money(approved - Number(claim.amount_paid));
      const paid = req.body?.amount_paid === undefined || req.body.amount_paid === null || req.body.amount_paid === ''
        ? remaining
        : money(parseFiniteNumber(req.body.amount_paid, 'amount_paid', { min: 0.01 }));
      if (paid !== remaining) {
        throw new ApiError(400, `Record the exact remaining approved amount (${remaining}) before marking this claim paid`);
      }
      changes.amount_paid = money(Number(claim.amount_paid) + paid);
      changes.paid_at = new Date();
      eventAmount = paid;

      // The insurer's money, recorded exactly like any other payment so the
      // bill's totals, receipts and reports include it.
      paymentId = await insertInsurerPayment(connection, claim, paid, req.user.id);
    }

    const fields = Object.keys(changes);
    await connection.query(
      `UPDATE claims SET ${fields.map(field => `${field} = ?`).join(', ')} WHERE id = ?`,
      [...fields.map(field => changes[field]), id]
    );
    await connection.query(
      `INSERT INTO claim_events (claim_id, from_status, to_status, amount, note, user_id) VALUES (?,?,?,?,?,?)`,
      [id, claim.status, target, eventAmount, target === 'rejected' ? (changes.rejection_reason || note) : note, req.user.id]
    );
    await recordAudit({
      req,
      connection,
      action: `claim.${target}`,
      table: 'claims',
      recordId: id,
      summary: `${claim.claim_number}: ${claim.status} to ${target}${eventAmount !== null ? ` (${eventAmount})` : ''}`,
      before: { status: claim.status, amount_approved: claim.amount_approved, amount_paid: claim.amount_paid },
      after: { status: target, amount: eventAmount, payment_id: paymentId },
    });
    const [updated] = await connection.query(`${CLAIM_SELECT} WHERE c.id = ?`, [id]);
    return updated[0];
  });
  res.json(result);
}));

router.post('/:id/payments', authenticate, authorize(...CLAIM_ROLES), writePatientData, asyncHandler(async (req, res) => {
  const id = parseInteger(req.params.id, 'id', { min: 1 });
  const amount = money(parseFiniteNumber(req.body?.amount, 'amount', { min: 0.01 }));
  const note = optionalText(req.body?.note, 'note', 400);

  const result = await withTransaction(pool, async connection => {
    const [claims] = await connection.query('SELECT * FROM claims WHERE id = ? FOR UPDATE', [id]);
    if (claims.length === 0) throw new ApiError(404, 'Claim not found');
    const claim = claims[0];
    if (!['approved', 'partially_approved', 'paid'].includes(claim.status)) {
      throw new ApiError(409, 'A payment can be recorded only for an approved claim');
    }

    const approved = money(claim.amount_approved);
    const alreadyPaid = money(claim.amount_paid);
    const remaining = money(approved - alreadyPaid);
    if (remaining <= 0) throw new ApiError(409, 'The approved amount has already been paid');
    if (amount > remaining) throw new ApiError(400, `amount cannot exceed the remaining approved amount (${remaining})`);

    const [bills] = await connection.query('SELECT payment_status FROM bills WHERE id = ? FOR UPDATE', [claim.bill_id]);
    if (!bills[0] || bills[0].payment_status === 'cancelled') {
      throw new ApiError(409, 'The bill for this claim is cancelled');
    }
    if (bills[0].payment_status === 'paid') throw new ApiError(409, 'The bill for this claim is already settled');

    const totalPaid = money(alreadyPaid + amount);
    const fullyPaid = totalPaid === approved;
    const status = fullyPaid ? 'paid' : claim.status;
    const paymentId = await insertInsurerPayment(connection, claim, amount, req.user.id);
    await connection.query(
      'UPDATE claims SET amount_paid = ?, status = ?, paid_at = ? WHERE id = ?',
      [totalPaid, status, fullyPaid ? new Date() : claim.paid_at, id]
    );
    await connection.query(
      'INSERT INTO claim_events (claim_id, from_status, to_status, amount, note, user_id) VALUES (?,?,?,?,?,?)',
      [id, claim.status, status, amount, note || 'Insurer payment recorded', req.user.id]
    );
    await recordAudit({
      req,
      connection,
      action: 'claim.payment_recorded',
      table: 'claims',
      recordId: id,
      summary: `${claim.claim_number}: insurer paid ${amount}; ${money(approved - totalPaid)} remains approved`,
      before: { status: claim.status, amount_paid: claim.amount_paid },
      after: { status, amount_paid: totalPaid, payment_id: paymentId },
    });
    const [updated] = await connection.query(`${CLAIM_SELECT} WHERE c.id = ?`, [id]);
    return updated[0];
  });
  res.status(201).json(result);
}));

router.post('/:id/resolve-shortfall', authenticate, authorize(...CLAIM_ROLES), writePatientData, asyncHandler(async (req, res) => {
  const id = parseInteger(req.params.id, 'id', { min: 1 });
  const resolution = req.body?.resolution;
  if (!['patient', 'write_off'].includes(resolution)) {
    throw new ApiError(400, 'resolution must be patient or write_off');
  }
  const reason = optionalText(req.body?.reason, 'reason', 400);
  if (!reason) throw new ApiError(400, 'reason is required');

  const result = await withTransaction(pool, async connection => {
    const [claims] = await connection.query('SELECT * FROM claims WHERE id = ? FOR UPDATE', [id]);
    if (claims.length === 0) throw new ApiError(404, 'Claim not found');
    const claim = claims[0];
    if (!['rejected', 'paid'].includes(claim.status)) {
      throw new ApiError(409, 'A shortfall can be resolved only after a claim is rejected or paid');
    }
    if (claim.shortfall_resolution) throw new ApiError(409, 'The claim shortfall has already been resolved');
    if (claim.status === 'paid' && Number(claim.amount_paid) < Number(claim.amount_approved || 0)) {
      throw new ApiError(409, 'The approved balance must be collected before resolving the claim shortfall');
    }

    const shortfall = money(Number(claim.amount_claimed) - Number(claim.amount_paid));
    if (shortfall <= 0) throw new ApiError(409, 'This claim has no shortfall to resolve');

    const [bills] = await connection.query('SELECT * FROM bills WHERE id = ? FOR UPDATE', [claim.bill_id]);
    const bill = bills[0];
    if (!bill || bill.payment_status === 'cancelled') throw new ApiError(409, 'The bill for this claim is cancelled');
    if (bill.payment_status === 'paid') throw new ApiError(409, 'A settled bill cannot be changed');

    if (resolution === 'patient') {
      await connection.query(
        'UPDATE bills SET patient_payable_amount = COALESCE(patient_payable_amount, net_amount) + ? WHERE id = ?',
        [shortfall, bill.id]
      );
    } else {
      await connection.query(
        'UPDATE bills SET insurance_writeoff_amount = COALESCE(insurance_writeoff_amount, 0) + ? WHERE id = ?',
        [shortfall, bill.id]
      );
    }
    await connection.query(
      `UPDATE claims
       SET shortfall_resolution = ?, shortfall_resolved_at = ?, shortfall_resolved_by = ?, shortfall_resolution_note = ?
       WHERE id = ?`,
      [resolution, new Date(), req.user.id, reason, id]
    );
    await recalculateBillPayment(connection, bill.id);
    await connection.query(
      'INSERT INTO claim_events (claim_id, from_status, to_status, amount, note, user_id) VALUES (?,?,?,?,?,?)',
      [id, claim.status, claim.status, shortfall, `${resolution === 'patient' ? 'Assigned to patient' : 'Written off'}: ${reason}`, req.user.id]
    );
    await recordAudit({
      req,
      connection,
      action: `claim.shortfall.${resolution}`,
      table: 'claims',
      recordId: id,
      summary: `${claim.claim_number}: ${resolution === 'patient' ? 'shortfall assigned to patient' : 'shortfall written off'} (${shortfall})`,
      before: {
        shortfall_resolution: claim.shortfall_resolution,
        patient_payable_amount: bill.patient_payable_amount,
        insurance_writeoff_amount: bill.insurance_writeoff_amount,
      },
      after: {
        shortfall_resolution: resolution,
        shortfall_amount: shortfall,
        reason,
        patient_payable_amount: resolution === 'patient'
          ? money(Number(bill.patient_payable_amount ?? bill.net_amount) + shortfall)
          : bill.patient_payable_amount,
        insurance_writeoff_amount: resolution === 'write_off'
          ? money(Number(bill.insurance_writeoff_amount || 0) + shortfall)
          : bill.insurance_writeoff_amount,
      },
    });
    const [updated] = await connection.query(`${CLAIM_SELECT} WHERE c.id = ?`, [id]);
    return updated[0];
  });
  res.json(result);
}));

// Notes and the insurer's own reference can be added at any stage without
// changing the status.
router.put('/:id', authenticate, authorize(...CLAIM_ROLES), writePatientData, asyncHandler(async (req, res) => {
  const id = parseInteger(req.params.id, 'id', { min: 1 });
  const [existing] = await pool.query('SELECT id FROM claims WHERE id = ?', [id]);
  if (existing.length === 0) throw new ApiError(404, 'Claim not found');
  const updates = {};
  if (req.body?.notes !== undefined) updates.notes = optionalText(req.body.notes, 'notes', 2000);
  if (req.body?.external_reference !== undefined) updates.external_reference = optionalText(req.body.external_reference, 'external_reference', 255);
  const fields = Object.keys(updates);
  if (fields.length === 0) throw new ApiError(400, 'No fields to update');
  await pool.query(
    `UPDATE claims SET ${fields.map(field => `${field} = ?`).join(', ')} WHERE id = ?`,
    [...fields.map(field => updates[field]), id]
  );
  await recordAudit({ req, action: 'claim.updated', table: 'claims', recordId: id, summary: `Updated claim ${id}: ${fields.join(', ')}` });
  const [claims] = await pool.query(`${CLAIM_SELECT} WHERE c.id = ?`, [id]);
  res.json(claims[0]);
}));

router.OWED_SQL = OWED_SQL;

module.exports = router;
