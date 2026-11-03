const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');

process.env.TEST_DATABASE_URL = process.env.TEST_DATABASE_URL || 'mysql://root:root@127.0.0.1:3306/hms_test';
process.env.JWT_SECRET = 'test-secret-that-is-at-least-32-characters-long';
process.env.NODE_ENV = 'test';

const setupDatabase = require('../config/setup');
const seedDatabase = require('../config/seed');
const app = require('../index');
const pool = require('../config/database');
const { csvCell, toCsv } = require('../utils/csv');

const tokens = new Map();
async function login(email = 'admin@hospital.com') {
  if (tokens.has(email)) return tokens.get(email);
  const response = await request(app).post('/api/auth/login').send({ email, password: 'password123' }).expect(200);
  tokens.set(email, response.body.token);
  return response.body.token;
}

before(async () => {
  await setupDatabase();
  await seedDatabase();
});

after(async () => {
  await pool.close();
});

test('csvCell quotes special characters and neutralises spreadsheet formulas', () => {
  assert.equal(csvCell('plain'), 'plain');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('line\nbreak'), '"line\nbreak"');
  assert.equal(csvCell('=HYPERLINK("http://evil")'), `"'=HYPERLINK(""http://evil"")"`);
  assert.equal(csvCell('+1'), "'+1");
  assert.equal(csvCell('-1'), "'-1");
  assert.equal(csvCell('@SUM(A1)'), "'@SUM(A1)");
  // Real numbers are not text, so a negative amount stays a number.
  assert.equal(csvCell(-5), '-5');
  assert.equal(csvCell(null), '');
  assert.equal(csvCell(undefined), '');
});

test('toCsv writes a BOM, a header row and CRLF line endings', () => {
  const out = toCsv([{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }], [{ a: 1, b: 'x' }]);
  assert.equal(out, '﻿A,B\r\n1,x\r\n');
});

test('bills export as CSV for billing staff, with filters, formula protection and an audit row', async () => {
  const admin = await login();

  const patient = await request(app)
    .post('/api/patients')
    .set('Authorization', `Bearer ${admin}`)
    .send({
      first_name: '=CMD()',
      last_name: 'Exporter',
      date_of_birth: '1990-01-01',
      gender: 'other',
      email: `export-${Date.now()}@example.com`,
    })
    .expect(201);

  const bill = await request(app)
    .post('/api/billing')
    .set('Authorization', `Bearer ${admin}`)
    .send({
      patient_id: patient.body.patient.id,
      items: [{ description: 'Export test', category: 'other', quantity: 1, unit_price: 42 }],
      tax: 0,
      payment_method: 'cash',
    })
    .expect(201);

  const response = await request(app)
    .get('/api/billing/export.csv')
    .set('Authorization', `Bearer ${admin}`)
    .query({ patient_id: patient.body.patient.id })
    .expect(200);

  assert.match(response.headers['content-type'], /text\/csv/);
  assert.match(response.headers['content-disposition'], /attachment; filename="bills-\d{4}-\d{2}-\d{2}\.csv"/);
  assert.equal(response.headers['cache-control'], 'no-store');

  const lines = response.text.replace(/^﻿/, '').trim().split('\r\n');
  assert.equal(lines[0].split(',')[0], 'Bill number');
  assert.equal(lines.length, 2, 'only the filtered patient\'s bill is exported');
  assert.ok(lines[1].includes("'=CMD()"), 'a name that starts with = is written as text, not a formula');
  assert.ok(lines[1].includes('42'));

  const [audit] = await pool.query(
    "SELECT summary FROM audit_log WHERE action = 'billing.export' ORDER BY id DESC LIMIT 1"
  );
  assert.ok(audit[0], 'the export is recorded in the audit log');
  assert.match(audit[0].summary, /Exported 1 bills/);
  assert.ok(bill.body.id);
});

test('bills export rejects bad filters and roles outside billing', async () => {
  const admin = await login();
  await request(app).get('/api/billing/export.csv').set('Authorization', `Bearer ${admin}`).query({ status: 'bogus' }).expect(400);
  await request(app).get('/api/billing/export.csv').set('Authorization', `Bearer ${admin}`).query({ from_date: 'nope' }).expect(400);
  await request(app)
    .get('/api/billing/export.csv')
    .set('Authorization', `Bearer ${admin}`)
    .query({ from_date: '2026-02-01', to_date: '2026-01-01' })
    .expect(400);

  const doctor = await login('doctor@hospital.com');
  await request(app).get('/api/billing/export.csv').set('Authorization', `Bearer ${doctor}`).expect(403);
  await request(app).get('/api/billing/export.csv').expect(401);
});
