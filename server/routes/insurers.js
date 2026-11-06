const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { authenticate, authorize } = require('../middleware/auth');
const { ApiError, asyncHandler, parseFiniteNumber, parseInteger } = require('../utils/http');
const { randomUUID } = require('../utils/ids');
const { recordAudit, pick } = require('../utils/audit');
const { money } = require('../utils/bills');
const { CLINICAL_ROLES_FOR_INSURERS_READ, INSURER_TYPES } = require('../config/insuranceRoles');

const AUDITED_FIELDS = ['name', 'code', 'type', 'coverage_percent', 'copay_fixed', 'is_active'];

function cleanText(value, name, { max = 255, required = false } = {}) {
  if (value === undefined) return undefined;
  const text = value === null ? '' : String(value).trim();
  if (!text) {
    if (required) throw new ApiError(400, `${name} is required`);
    return null;
  }
  if (text.length > max) throw new ApiError(400, `${name} must be at most ${max} characters`);
  return text;
}

// Reads and validates the editable fields. With `partial`, only fields that were
// actually sent are returned, so a PUT can change one thing without restating
// the rest.
function readInsurerBody(body, { partial }) {
  const out = {};
  const name = cleanText(body.name, 'name', { required: !partial });
  if (name !== undefined) {
    if (name && name.length < 2) throw new ApiError(400, 'name must be at least 2 characters');
    out.name = name;
  }
  const code = cleanText(body.code, 'code', { max: 50 });
  if (code !== undefined) {
    if (code && !/^[A-Za-z0-9_-]+$/.test(code)) {
      throw new ApiError(400, 'code may contain only letters, numbers, hyphens and underscores');
    }
    out.code = code ? code.toUpperCase() : null;
  }
  if (body.type !== undefined || !partial) {
    const type = body.type === undefined ? 'private' : body.type;
    if (!INSURER_TYPES.includes(type)) throw new ApiError(400, `type must be one of: ${INSURER_TYPES.join(', ')}`);
    out.type = type;
  }
  if (body.coverage_percent !== undefined || !partial) {
    // Two decimals is the column's precision; more would be silently rounded.
    out.coverage_percent = money(parseFiniteNumber(body.coverage_percent ?? 0, 'coverage_percent', { min: 0, max: 100 }));
  }
  if (body.copay_fixed !== undefined) {
    out.copay_fixed = money(parseFiniteNumber(body.copay_fixed ?? 0, 'copay_fixed', { min: 0 }));
  }
  for (const field of ['contact_name', 'email', 'phone']) {
    const value = cleanText(body[field], field);
    if (value !== undefined) out[field] = value;
  }
  if (out.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.email)) throw new ApiError(400, 'email is not a valid address');
  const notes = cleanText(body.notes, 'notes', { max: 2000 });
  if (notes !== undefined) out.notes = notes;
  if (body.is_active !== undefined) {
    if (![true, false, 0, 1, '0', '1', 'true', 'false'].includes(body.is_active)) {
      throw new ApiError(400, 'is_active must be true or false');
    }
    out.is_active = body.is_active === true || body.is_active === 1 || body.is_active === '1' || body.is_active === 'true' ? 1 : 0;
  }
  return out;
}

function translateDuplicate(error) {
  if (error?.code === 'ER_DUP_ENTRY') {
    const field = /code/i.test(String(error.message)) ? 'code' : 'name';
    throw new ApiError(409, `An insurer with this ${field} already exists`);
  }
  throw error;
}

// Everyone who registers or bills a patient needs the list for the dropdown;
// only administrators may change it, because the percentages decide what the
// hospital charges and what it claims.
router.get('/', authenticate, authorize(...CLINICAL_ROLES_FOR_INSURERS_READ), asyncHandler(async (req, res) => {
  const activeOnly = req.query.active === '1' || req.query.active === 'true';
  const [rows] = await pool.query(
    `SELECT i.*,
            (SELECT COUNT(*) FROM patients p WHERE p.insurer_id = i.id) AS patient_count
     FROM insurers i ${activeOnly ? 'WHERE i.is_active = 1' : ''}
     ORDER BY i.is_active DESC, i.name`
  );
  res.json({ insurers: rows });
}));

router.get('/:id', authenticate, authorize(...CLINICAL_ROLES_FOR_INSURERS_READ), asyncHandler(async (req, res) => {
  const id = parseInteger(req.params.id, 'id', { min: 1 });
  const [rows] = await pool.query('SELECT * FROM insurers WHERE id = ?', [id]);
  if (rows.length === 0) throw new ApiError(404, 'Insurer not found');
  res.json(rows[0]);
}));

router.post('/', authenticate, authorize('admin'), asyncHandler(async (req, res) => {
  const data = readInsurerBody(req.body || {}, { partial: false });
  const fields = { uuid: randomUUID(), is_active: 1, ...data };
  const columns = Object.keys(fields);
  let result;
  try {
    [result] = await pool.query(
      `INSERT INTO insurers (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
      columns.map(column => fields[column])
    );
  } catch (error) {
    translateDuplicate(error);
  }
  const [rows] = await pool.query('SELECT * FROM insurers WHERE id = ?', [result.insertId]);
  await recordAudit({
    req,
    action: 'insurer.created',
    table: 'insurers',
    recordId: result.insertId,
    summary: `Created insurer ${rows[0].name}`,
    after: pick(rows[0], AUDITED_FIELDS),
  });
  res.status(201).json(rows[0]);
}));

router.put('/:id', authenticate, authorize('admin'), asyncHandler(async (req, res) => {
  const id = parseInteger(req.params.id, 'id', { min: 1 });
  const [existing] = await pool.query('SELECT * FROM insurers WHERE id = ?', [id]);
  if (existing.length === 0) throw new ApiError(404, 'Insurer not found');
  const updates = readInsurerBody(req.body || {}, { partial: true });
  const fields = Object.keys(updates);
  if (fields.length === 0) throw new ApiError(400, 'No fields to update');
  try {
    await pool.query(
      `UPDATE insurers SET ${fields.map(field => `${field} = ?`).join(', ')} WHERE id = ?`,
      [...fields.map(field => updates[field]), id]
    );
  } catch (error) {
    translateDuplicate(error);
  }
  const [rows] = await pool.query('SELECT * FROM insurers WHERE id = ?', [id]);
  await recordAudit({
    req,
    action: 'insurer.updated',
    table: 'insurers',
    recordId: id,
    summary: `Updated insurer ${rows[0].name}: ${fields.join(', ')}`,
    before: pick(existing[0], AUDITED_FIELDS),
    after: pick(rows[0], AUDITED_FIELDS),
  });
  res.json(rows[0]);
}));

// An insurer that has ever been used is part of the financial record, so it is
// switched off rather than removed. Only an unused one can be deleted.
router.delete('/:id', authenticate, authorize('admin'), asyncHandler(async (req, res) => {
  const id = parseInteger(req.params.id, 'id', { min: 1 });
  const [existing] = await pool.query('SELECT * FROM insurers WHERE id = ?', [id]);
  if (existing.length === 0) throw new ApiError(404, 'Insurer not found');
  const [[usage]] = await pool.query(
    `SELECT (SELECT COUNT(*) FROM patients WHERE insurer_id = ?) AS patients,
            (SELECT COUNT(*) FROM bills WHERE insurer_id = ?) AS bills,
            (SELECT COUNT(*) FROM claims WHERE insurer_id = ?) AS claims`,
    [id, id, id]
  );
  if (Number(usage.patients) + Number(usage.bills) + Number(usage.claims) > 0) {
    throw new ApiError(409, 'This insurer is used by patients, bills or claims. Deactivate it instead of deleting it.');
  }
  await pool.query('DELETE FROM insurers WHERE id = ?', [id]);
  await recordAudit({
    req,
    action: 'insurer.deleted',
    table: 'insurers',
    recordId: id,
    summary: `Deleted insurer ${existing[0].name}`,
    before: pick(existing[0], AUDITED_FIELDS),
  });
  res.json({ message: 'Insurer deleted' });
}));

module.exports = router;
