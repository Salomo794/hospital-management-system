const { after, before, beforeEach, test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');

process.env.TEST_DATABASE_URL = process.env.TEST_DATABASE_URL || 'mysql://root:root@127.0.0.1:3306/hms_test';
process.env.JWT_SECRET = 'test-secret-that-is-at-least-32-characters-long';
process.env.NODE_ENV = 'test';
process.env.ALLOW_SIMULATED_PAYMENTS = 'true';
process.env.MOBILE_MONEY_ENABLED = 'true';
process.env.MOBILE_MONEY_MOCK = 'true';

const setupDatabase = require('../config/setup');
const seedDatabase = require('../config/seed');
const app = require('../index');
const pool = require('../config/database');
const rateLimit = require('../middleware/rateLimit');
const { patientBalanceById } = require('../utils/bills');

const tokens = new Map();
async function login(email = 'admin@hospital.com') {
  if (tokens.has(email)) return tokens.get(email);
  const response = await request(app).post('/api/auth/login').send({ email, password: 'password123' }).expect(200);
  tokens.set(email, response.body.token);
  return response.body.token;
}
const as = async email => ({ Authorization: `Bearer ${await login(email)}` });
const admin = () => as('admin@hospital.com');
const receptionist = () => as('receptionist@hospital.com');
const doctor = () => as('doctor@hospital.com');
const nurse = () => as('nurse@hospital.com');

let counter = 0;
const unique = label => `${label}-${Date.now()}-${++counter}`;

// Resolved once, so helpers that return a chainable request (and so cannot be
// async) can still send an administrator's token.
let adminHeaders;

before(async () => {
  await setupDatabase();
  await seedDatabase();
  adminHeaders = await as('admin@hospital.com');
});

// Each case spends many writes from one loopback address; start every one with
// fresh budgets so the suite measures the feature, not the throttle.
beforeEach(() => {
  rateLimit.clearAll();
});

after(async () => {
  await pool.close();
});

async function createInsurer(overrides = {}) {
  const response = await request(app)
    .post('/api/insurers')
    .set(await admin())
    .send({ name: unique('Insurer'), code: unique('C').toUpperCase(), type: 'private', coverage_percent: 80, ...overrides })
    .expect(201);
  return response.body;
}

async function createPatient(overrides = {}) {
  const email = `${unique('ins')}@example.com`;
  const response = await request(app)
    .post('/api/patients')
    .set(await admin())
    .send({
      first_name: 'Ins',
      last_name: 'Patient',
      date_of_birth: '1990-01-01',
      gender: 'other',
      email,
      phone: '0551234567',
      ...overrides,
    })
    .expect(201);
  return { ...response.body.patient, email, plain_pin: response.body.plain_pin };
}

async function createBill(patientId, overrides = {}) {
  const response = await request(app)
    .post('/api/billing')
    .set(await admin())
    .send({
      patient_id: patientId,
      items: [{ description: 'Consultation', category: 'consultation', quantity: 1, unit_price: 100 }],
      tax: 0,
      ...overrides,
    })
    .expect(201);
  return response.body;
}

async function claimFor(billNumberOrId) {
  const [rows] = await pool.query(
    `SELECT c.* FROM claims c JOIN bills b ON b.id = c.bill_id WHERE b.id = ? OR b.bill_number = ?`,
    [billNumberOrId, billNumberOrId]
  );
  return rows[0];
}

const transition = (claimId, body, headers = adminHeaders) => request(app)
  .post(`/api/claims/${claimId}/transition`)
  .set(headers)
  .send(body);

// An insured patient on an active insurer with cover that has not expired.
async function insuredPatient(insurerOverrides = {}, patientOverrides = {}) {
  const insurer = await createInsurer(insurerOverrides);
  const patient = await createPatient({
    insurer_id: insurer.id,
    insurance_number: unique('MEM'),
    insurance_expiry_date: '2099-12-31',
    ...patientOverrides,
  });
  return { insurer, patient };
}

test('new databases start with example insurers that are switched off until an administrator confirms them', async () => {
  const response = await request(app).get('/api/insurers').set(await admin()).expect(200);
  const rama = response.body.insurers.find(insurer => insurer.code === 'RAMA');
  assert.ok(rama, 'RAMA is seeded');
  assert.equal(Number(rama.is_active), 0);
  assert.match(rama.notes, /EXAMPLE VALUES ONLY/);

  const patient = await createPatient();
  await request(app)
    .put(`/api/patients/${patient.id}`)
    .set(await admin())
    .send({ insurer_id: rama.id })
    .expect(400);
});

test('only administrators can change insurers, and the list is open to the clinical and billing roles', async () => {
  const body = { name: unique('Perm'), coverage_percent: 70 };
  for (const who of [receptionist, doctor, nurse]) {
    await request(app).post('/api/insurers').set(await who()).send(body).expect(403);
  }
  await request(app).post('/api/insurers').send(body).expect(401);

  const created = await request(app).post('/api/insurers').set(await admin()).send(body).expect(201);
  for (const who of [admin, receptionist, doctor, nurse]) {
    const list = await request(app).get('/api/insurers').set(await who()).expect(200);
    assert.ok(list.body.insurers.some(insurer => insurer.id === created.body.id));
  }
  await request(app).put(`/api/insurers/${created.body.id}`).set(await receptionist()).send({ coverage_percent: 10 }).expect(403);
  await request(app).delete(`/api/insurers/${created.body.id}`).set(await doctor()).expect(403);
});

test('insurers are validated, kept unique, audited, and deactivated rather than deleted once used', async () => {
  const insurer = await createInsurer({ coverage_percent: 75.5, copay_fixed: 5 });
  assert.equal(Number(insurer.coverage_percent), 75.5);
  assert.equal(Number(insurer.copay_fixed), 5);
  assert.equal(Number(insurer.is_active), 1);

  const headers = await admin();
  await request(app).post('/api/insurers').set(headers).send({ name: insurer.name, coverage_percent: 50 }).expect(409);
  await request(app).post('/api/insurers').set(headers).send({ name: unique('Dup'), code: insurer.code, coverage_percent: 50 }).expect(409);
  await request(app).post('/api/insurers').set(headers).send({ name: unique('Bad'), coverage_percent: 101 }).expect(400);
  await request(app).post('/api/insurers').set(headers).send({ name: unique('Bad'), coverage_percent: -1 }).expect(400);
  await request(app).post('/api/insurers').set(headers).send({ name: unique('Bad'), coverage_percent: 'lots' }).expect(400);
  await request(app).post('/api/insurers').set(headers).send({ name: unique('Bad'), type: 'imaginary' }).expect(400);
  await request(app).post('/api/insurers').set(headers).send({ name: 'x' }).expect(400);
  await request(app).post('/api/insurers').set(headers).send({ name: unique('Bad'), email: 'not-an-email' }).expect(400);
  await request(app).put(`/api/insurers/${insurer.id}`).set(headers).send({}).expect(400);
  await request(app).put('/api/insurers/99999999').set(headers).send({ coverage_percent: 10 }).expect(404);

  const updated = await request(app).put(`/api/insurers/${insurer.id}`).set(headers).send({ coverage_percent: 90 }).expect(200);
  assert.equal(Number(updated.body.coverage_percent), 90);
  assert.equal(updated.body.name, insurer.name, 'a partial update leaves other fields alone');

  const [audit] = await pool.query(
    "SELECT action FROM audit_log WHERE table_name = 'insurers' AND record_id = ? ORDER BY id",
    [insurer.id]
  );
  assert.deepEqual(audit.map(row => row.action), ['insurer.created', 'insurer.updated']);

  // Once a patient uses it, it cannot be deleted; an unused one can.
  await createPatient({ insurer_id: insurer.id });
  await request(app).delete(`/api/insurers/${insurer.id}`).set(headers).expect(409);
  const unused = await createInsurer();
  await request(app).delete(`/api/insurers/${unused.id}`).set(headers).expect(200);
  await request(app).get(`/api/insurers/${unused.id}`).set(headers).expect(404);
});

test('a patient is linked to an insurer, which keeps the provider name in step', async () => {
  const insurer = await createInsurer();
  const patient = await createPatient({
    insurer_id: insurer.id,
    insurance_provider: 'something typed that should be replaced',
    insurance_number: 'MEM-123',
    insurance_policy_holder: 'Parent Holder',
    insurance_expiry_date: '2099-01-31',
  });
  assert.equal(patient.insurer_id, insurer.id);
  assert.equal(patient.insurance_provider, insurer.name);
  assert.equal(patient.insurance_policy_holder, 'Parent Holder');
  assert.equal(String(patient.insurance_expiry_date).slice(0, 10), '2099-01-31');

  const headers = await admin();
  await request(app).post('/api/patients').set(headers).send({
    first_name: 'Bad', last_name: 'Link', date_of_birth: '1990-01-01', gender: 'other', insurer_id: 99999999,
  }).expect(400);
  await request(app).put(`/api/patients/${patient.id}`).set(headers).send({ insurance_expiry_date: 'next year' }).expect(400);

  // Unlinking clears the provider name as well.
  await request(app).put(`/api/patients/${patient.id}`).set(headers).send({ insurer_id: null }).expect(200);
  const after = await request(app).get(`/api/patients/${patient.id}`).set(headers).expect(200);
  const record = after.body.patient || after.body;
  assert.equal(record.insurer_id, null);
  assert.equal(record.insurance_provider, null);
});

test('an insurer switched off later stays on patients who already have it but cannot be chosen again', async () => {
  const { insurer, patient } = await insuredPatient();
  const headers = await admin();
  await request(app).put(`/api/insurers/${insurer.id}`).set(headers).send({ is_active: false }).expect(200);

  // Editing the same patient with the same inactive insurer is fine...
  await request(app).put(`/api/patients/${patient.id}`).set(headers).send({ insurer_id: insurer.id, phone: '0551234567' }).expect(200);
  // ...but choosing it for someone else is not.
  const other = await createPatient();
  await request(app).put(`/api/patients/${other.id}`).set(headers).send({ insurer_id: insurer.id }).expect(400);
});

test('a bill for an insured patient is split into insurer and patient shares and starts a draft claim', async () => {
  const { insurer, patient } = await insuredPatient({ coverage_percent: 80 });
  const bill = await createBill(patient.id);

  assert.equal(Number(bill.net_amount), 100);
  assert.equal(Number(bill.insurance_claim_amount), 80);
  assert.equal(Number(bill.patient_payable_amount), 20);
  assert.equal(bill.insurer_id, insurer.id);
  assert.equal(Number(bill.insurance_coverage_percent), 80);
  assert.equal(bill.payment_status, 'pending');

  const claim = await claimFor(bill.id);
  assert.ok(claim, 'a claim was created with the bill');
  assert.equal(claim.status, 'draft');
  assert.equal(Number(claim.amount_claimed), 80);
  assert.equal(claim.insurer_id, insurer.id);
  assert.match(claim.claim_number, /^CLM-/);

  const [events] = await pool.query('SELECT to_status FROM claim_events WHERE claim_id = ?', [claim.id]);
  assert.deepEqual(events.map(row => row.to_status), ['draft']);
});

test('items the insurer does not cover stay with the patient, and the preview matches what is saved', async () => {
  const { patient } = await insuredPatient({ coverage_percent: 80 });
  const payload = {
    patient_id: patient.id,
    items: [
      { description: 'Consultation', category: 'consultation', quantity: 1, unit_price: 60 },
      { description: 'Private room upgrade', category: 'room', quantity: 1, unit_price: 40, insurance_covered: false },
    ],
    tax: 0,
  };
  const preview = await request(app).post('/api/billing/preview').set(await admin()).send(payload).expect(200);
  assert.equal(preview.body.net_amount, 100);
  assert.equal(preview.body.insurance_applied, true);
  assert.equal(preview.body.insurer_share, 48);
  assert.equal(preview.body.patient_share, 52);

  const bill = await createBill(patient.id, payload);
  assert.equal(Number(bill.insurance_claim_amount), preview.body.insurer_share);
  assert.equal(Number(bill.patient_payable_amount), preview.body.patient_share);
  assert.deepEqual(bill.items.map(item => Number(item.insurance_covered)), [1, 0]);

  // The preview saves nothing.
  const [bills] = await pool.query('SELECT COUNT(*) AS count FROM bills WHERE patient_id = ?', [patient.id]);
  assert.equal(Number(bills[0].count), 1);
});

test('tax and discount are shared out in proportion between the insurer and the patient', async () => {
  const { patient } = await insuredPatient({ coverage_percent: 90 });
  // 200 of items, 20 discount, 10% default tax on 180 = 18 -> net 198.
  const bill = await createBill(patient.id, {
    items: [{ description: 'Procedure', category: 'procedure', quantity: 2, unit_price: 100 }],
    discount: 20,
    tax: undefined,
  });
  assert.equal(Number(bill.net_amount), 198);
  assert.equal(Number(bill.insurance_claim_amount), 178.2);
  assert.equal(Number(bill.patient_payable_amount), 19.8);
});

test('a fixed co-pay is taken from the insurer share', async () => {
  const { patient } = await insuredPatient({ coverage_percent: 90, copay_fixed: 15 });
  const bill = await createBill(patient.id);
  assert.equal(Number(bill.insurance_claim_amount), 85);
  assert.equal(Number(bill.patient_payable_amount), 15);
});

test('cover that cannot be used produces a self-pay bill and says why', async () => {
  const headers = await admin();

  // Expired cover.
  const expired = await insuredPatient({}, { insurance_expiry_date: '2020-01-01' });
  const expiredPreview = await request(app).post('/api/billing/preview').set(headers).send({
    patient_id: expired.patient.id,
    items: [{ description: 'Visit', category: 'consultation', quantity: 1, unit_price: 100 }],
    tax: 0,
  }).expect(200);
  assert.equal(expiredPreview.body.coverage_status, 'expired');
  assert.match(expiredPreview.body.insurance_warning, /expired on 2020-01-01/);
  assert.equal(expiredPreview.body.insurer_share, 0);
  assert.equal(expiredPreview.body.patient_share, 100);
  const expiredBill = await createBill(expired.patient.id);
  assert.equal(expiredBill.insurer_id, null);
  assert.equal(Number(expiredBill.insurance_claim_amount), 0);
  assert.equal(Number(expiredBill.patient_payable_amount), 100);
  assert.equal(await claimFor(expiredBill.id), undefined, 'no claim for a self-pay bill');

  const coverage = await request(app).get(`/api/billing/coverage/${expired.patient.id}`).set(headers).expect(200);
  assert.equal(coverage.body.status, 'expired');
  assert.equal(coverage.body.expiry_date, '2020-01-01');

  // Provider typed as text only: nothing to bill.
  const typed = await createPatient({ insurance_provider: 'Aetna', insurance_number: 'A-1' });
  const typedCoverage = await request(app).get(`/api/billing/coverage/${typed.id}`).set(headers).expect(200);
  assert.equal(typedCoverage.body.status, 'unlinked');
  assert.match(typedCoverage.body.warning, /Aetna/);

  // Insurer switched off after the patient was linked.
  const { insurer, patient } = await insuredPatient();
  await request(app).put(`/api/insurers/${insurer.id}`).set(headers).send({ is_active: false }).expect(200);
  const inactive = await request(app).get(`/api/billing/coverage/${patient.id}`).set(headers).expect(200);
  assert.equal(inactive.body.status, 'inactive');
  assert.equal((await createBill(patient.id)).insurer_id, null);

  // No insurance at all.
  const none = await createPatient();
  assert.equal((await request(app).get(`/api/billing/coverage/${none.id}`).set(headers).expect(200)).body.status, 'none');
});

test('a patient with valid cover can still be billed as self-pay on request', async () => {
  const { patient } = await insuredPatient();
  const bill = await createBill(patient.id, { apply_insurance: false });
  assert.equal(bill.insurer_id, null);
  assert.equal(Number(bill.insurance_claim_amount), 0);
  assert.equal(Number(bill.patient_payable_amount), 100);
  assert.equal(await claimFor(bill.id), undefined);
});

test('the desk collects only the patient\'s share, and the insurer\'s share is settled by the claim', async () => {
  const { patient } = await insuredPatient({ coverage_percent: 80 });
  const bill = await createBill(patient.id);
  const headers = await admin();
  const pay = body => request(app).post(`/api/billing/${bill.id}/payments`).set(headers).send(body);

  // The patient cannot be charged more than their 20, even though the bill is 100.
  const tooMuch = await pay({ amount: 60, payment_method: 'cash' }).expect(400);
  assert.match(tooMuch.body.error || tooMuch.body.message || JSON.stringify(tooMuch.body), /patient's balance of 20/);
  // And insurance cannot be typed in as a payment: the claim does that.
  await pay({ amount: 10, payment_method: 'insurance' }).expect(400);

  const paid = await pay({ amount: 20, payment_method: 'cash' }).expect(201);
  assert.equal(Number(paid.body.bill.paid_amount), 20);
  assert.equal(paid.body.bill.payment_status, 'partial', 'the insurer\'s 80 is still outstanding');

  await pay({ amount: 1, payment_method: 'cash' }).expect(409);

  const balance = await patientBalanceById(pool, bill.id);
  assert.equal(balance.insured, true);
  assert.equal(balance.outstanding, 0);
  assert.equal(balance.insurerShare, 80);
});

test('mobile money for an insured bill asks the patient for their share only', async () => {
  const { patient } = await insuredPatient({ coverage_percent: 80 });
  const bill = await createBill(patient.id);
  const initiated = await request(app)
    .post(`/api/billing/${bill.id}/mobile-money`)
    .set(await admin())
    .send({ phone: '0551234567', network: 'mtn', email: 'patient@example.com' })
    .expect(202);
  assert.equal(Number(initiated.body.payment.amount), 20, 'charged the patient\'s 20, not the whole 100');
  // A pending charge is not money yet, so the patient's balance is unchanged.
  assert.equal((await patientBalanceById(pool, bill.id)).outstanding, 20);
});

test('a claim goes from draft to paid, records the insurer\'s money against the bill, and logs every step', async () => {
  const { patient } = await insuredPatient({ coverage_percent: 80 });
  const bill = await createBill(patient.id);
  const claim = await claimFor(bill.id);
  const headers = await admin();

  await request(app).post(`/api/billing/${bill.id}/payments`).set(headers)
    .send({ amount: 20, payment_method: 'cash' }).expect(201);

  // No skipping ahead.
  await transition(claim.id, { status: 'paid' }).expect(409);
  await transition(claim.id, { status: 'approved' }).expect(409);
  await transition(claim.id, { status: 'draft' }).expect(409);
  await transition(claim.id, { status: 'banana' }).expect(400);

  const submitted = await transition(claim.id, { status: 'submitted', external_reference: 'INS-REF-9' }).expect(200);
  assert.equal(submitted.body.status, 'submitted');
  assert.ok(submitted.body.submitted_at);
  assert.equal(submitted.body.external_reference, 'INS-REF-9');
  assert.equal(Number(submitted.body.amount_owed), 80);

  const approved = await transition(claim.id, { status: 'approved' }).expect(200);
  assert.equal(Number(approved.body.amount_approved), 80);
  assert.ok(approved.body.decided_at);

  // Cannot be paid more than approved.
  await transition(claim.id, { status: 'paid', amount_paid: 81 }).expect(400);
  await transition(claim.id, { status: 'paid', amount_paid: 79 }).expect(400);
  const paid = await transition(claim.id, { status: 'paid' }).expect(200);
  assert.equal(paid.body.status, 'paid');
  assert.equal(Number(paid.body.amount_paid), 80);
  assert.ok(paid.body.paid_at);
  assert.equal(Number(paid.body.amount_owed), 0);

  const billAfter = await request(app).get(`/api/billing/${bill.id}`).set(headers).expect(200);
  assert.equal(Number(billAfter.body.paid_amount), 100);
  assert.equal(billAfter.body.payment_status, 'paid');
  const insurancePayment = billAfter.body.payments.find(payment => payment.payment_method === 'insurance');
  assert.ok(insurancePayment);
  assert.equal(Number(insurancePayment.amount), 80);
  assert.ok(insurancePayment.transaction_reference.startsWith(`claim:${claim.claim_number}:`));

  // Paying twice is not possible, so the insurer's money cannot be recorded twice.
  await transition(claim.id, { status: 'paid' }).expect(409);
  const [payments] = await pool.query("SELECT COUNT(*) AS count FROM payments WHERE bill_id = ? AND payment_method = 'insurance'", [bill.id]);
  assert.equal(Number(payments[0].count), 1);

  const detail = await request(app).get(`/api/claims/${claim.id}`).set(headers).expect(200);
  assert.deepEqual(detail.body.events.map(event => `${event.from_status || '-'}>${event.to_status}`), [
    '->draft', 'draft>submitted', 'submitted>approved', 'approved>paid',
  ]);
  assert.ok(detail.body.events.slice(1).every(event => event.user_id), 'each change records who made it');
  assert.equal(detail.body.items.length, 1);

  const [audit] = await pool.query(
    "SELECT action FROM audit_log WHERE table_name = 'claims' AND record_id = ? ORDER BY id",
    [claim.id]
  );
  assert.deepEqual(audit.map(row => row.action), ['claim.created', 'claim.submitted', 'claim.approved', 'claim.paid']);
});

test('a rejected claim needs a reason, can be sent again, and a part-approved one pays only what was approved', async () => {
  const { patient } = await insuredPatient({ coverage_percent: 80 });
  const bill = await createBill(patient.id);
  const claim = await claimFor(bill.id);

  await transition(claim.id, { status: 'submitted' }).expect(200);
  await transition(claim.id, { status: 'rejected' }).expect(400);
  await transition(claim.id, { status: 'rejected', rejection_reason: '   ' }).expect(400);
  const rejected = await transition(claim.id, { status: 'rejected', rejection_reason: 'Member number not found' }).expect(200);
  assert.equal(rejected.body.rejection_reason, 'Member number not found');
  assert.equal(Number(rejected.body.amount_owed), 0, 'a rejected claim is not counted as owed');
  await transition(claim.id, { status: 'paid' }).expect(409);

  const resent = await transition(claim.id, { status: 'submitted', note: 'Corrected member number' }).expect(200);
  assert.equal(resent.body.rejection_reason, null);
  assert.equal(Number(resent.body.amount_owed), 80);

  // Part-approval must really be part.
  await transition(claim.id, { status: 'partially_approved' }).expect(400);
  await transition(claim.id, { status: 'partially_approved', amount_approved: 0 }).expect(400);
  await transition(claim.id, { status: 'partially_approved', amount_approved: 80 }).expect(400);
  await transition(claim.id, { status: 'partially_approved', amount_approved: 95 }).expect(400);
  await transition(claim.id, { status: 'approved', amount_approved: 70 }).expect(400);
  const partial = await transition(claim.id, { status: 'partially_approved', amount_approved: 70 }).expect(200);
  assert.equal(Number(partial.body.amount_approved), 70);
  assert.equal(Number(partial.body.amount_owed), 70);

  await transition(claim.id, { status: 'paid', amount_paid: 75 }).expect(400);
  const paid = await transition(claim.id, { status: 'paid' }).expect(200);
  assert.equal(Number(paid.body.amount_paid), 70);

  const headers = await admin();
  const billAfter = await request(app).get(`/api/billing/${bill.id}`).set(headers).expect(200);
  assert.equal(Number(billAfter.body.paid_amount), 70);
  assert.equal(billAfter.body.payment_status, 'partial', 'the 10 the insurer would not pay is still open');

  const detail = await request(app).get(`/api/claims/${claim.id}`).set(headers).expect(200);
  assert.deepEqual(detail.body.events.map(event => event.to_status), [
    'draft', 'submitted', 'rejected', 'submitted', 'partially_approved', 'paid',
  ]);
  assert.equal(detail.body.events[2].note, 'Member number not found');
});

test('claims are for the billing team only', async () => {
  const { patient } = await insuredPatient();
  const bill = await createBill(patient.id);
  const claim = await claimFor(bill.id);

  await request(app).get('/api/claims').expect(401);
  for (const who of [doctor, nurse]) {
    const headers = await who();
    await request(app).get('/api/claims').set(headers).expect(403);
    await request(app).get(`/api/claims/${claim.id}`).set(headers).expect(403);
    await request(app).get('/api/claims/report').set(headers).expect(403);
    await request(app).get('/api/claims/summary').set(headers).expect(403);
    await transition(claim.id, { status: 'submitted' }, headers).expect(403);
  }
  const headers = await receptionist();
  await request(app).get('/api/claims').set(headers).expect(200);
  await transition(claim.id, { status: 'submitted' }, headers).expect(200);
  await request(app).get('/api/claims/99999999').set(headers).expect(404);
  await transition(99999999, { status: 'submitted' }, headers).expect(404);
});

test('claims can be listed, filtered and searched, and notes can be added without changing status', async () => {
  const { insurer, patient } = await insuredPatient();
  const bill = await createBill(patient.id);
  const claim = await claimFor(bill.id);
  const headers = await admin();

  const byInsurer = await request(app).get(`/api/claims?insurer_id=${insurer.id}`).set(headers).expect(200);
  assert.equal(byInsurer.body.claims.length, 1);
  assert.equal(byInsurer.body.claims[0].insurer_name, insurer.name);
  assert.equal(byInsurer.body.claims[0].bill_number, bill.bill_number);
  assert.equal(byInsurer.body.pagination.total, 1);

  const byNumber = await request(app).get(`/api/claims?search=${claim.claim_number}`).set(headers).expect(200);
  assert.equal(byNumber.body.claims.length, 1);
  assert.equal((await request(app).get(`/api/claims?insurer_id=${insurer.id}&status=paid`).set(headers).expect(200)).body.claims.length, 0);
  assert.equal((await request(app).get('/api/claims?search=%25').set(headers).expect(200)).body.claims.length, 0, 'a % in search is literal');
  await request(app).get('/api/claims?status=bogus').set(headers).expect(400);
  await request(app).get('/api/claims?insurer_id=abc').set(headers).expect(400);

  const noted = await request(app).put(`/api/claims/${claim.id}`).set(headers)
    .send({ notes: 'Called insurer, expecting reply Friday', external_reference: 'EXT-1' }).expect(200);
  assert.equal(noted.body.status, 'draft');
  assert.equal(noted.body.notes, 'Called insurer, expecting reply Friday');
  await request(app).put(`/api/claims/${claim.id}`).set(headers).send({}).expect(400);

  const summary = await request(app).get('/api/claims/summary').set(headers).expect(200);
  assert.ok(summary.body.by_status.draft.count >= 1);
  assert.deepEqual(Object.keys(summary.body.by_status), ['draft', 'submitted', 'approved', 'partially_approved', 'rejected', 'paid']);
});

test('the insurers-owe-us report ages what is owed and separates drafts, rejections and shortfalls', async () => {
  const insurer = await createInsurer({ coverage_percent: 80 });
  const make = async () => {
    const patient = await createPatient({ insurer_id: insurer.id, insurance_expiry_date: '2099-12-31' });
    const bill = await createBill(patient.id);
    return claimFor(bill.id);
  };
  const [aged45, aged100, fresh, draft, rejected, shortPaid] = [
    await make(), await make(), await make(), await make(), await make(), await make(),
  ];

  for (const claim of [aged45, aged100, fresh, rejected, shortPaid]) {
    await transition(claim.id, { status: 'submitted' }).expect(200);
  }
  await transition(rejected.id, { status: 'rejected', rejection_reason: 'Not covered' }).expect(200);
  await transition(shortPaid.id, { status: 'partially_approved', amount_approved: 60 }).expect(200);
  await transition(shortPaid.id, { status: 'paid' }).expect(200);

  // Back-date two claims so they land in older buckets.
  await pool.query('UPDATE claims SET submitted_at = DATE_SUB(NOW(), INTERVAL 45 DAY) WHERE id = ?', [aged45.id]);
  await pool.query('UPDATE claims SET submitted_at = DATE_SUB(NOW(), INTERVAL 100 DAY) WHERE id = ?', [aged100.id]);

  const report = await request(app).get('/api/claims/report').set(await admin()).expect(200);
  const row = report.body.insurers.find(item => item.insurer_id === insurer.id);
  assert.ok(row, 'insurer appears in the report');
  assert.equal(row.owed, 240, 'three open claims of 80');
  assert.equal(row.open_claims, 3);
  assert.deepEqual(row.ageing, { '0-30': 80, '31-60': 80, '61-90': 0, '90+': 80 });
  assert.equal(row.draft_claims, 1);
  assert.equal(row.draft_amount, 80);
  assert.equal(row.rejected_claims, 1);
  assert.equal(row.rejected_amount, 80);
  assert.equal(row.shortfall, 20, 'asked 80, was paid 60');
  assert.equal(draft.status, 'draft');
  assert.match(report.body.as_of, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(report.body.totals.owed >= 240);
  assert.ok(report.body.totals.ageing['90+'] >= 80);
});

test('a batch of claims exports as CSV for one insurer, with formulas neutralised', async () => {
  const insurer = await createInsurer();
  const patient = await createPatient({
    first_name: '=CMD()',
    last_name: 'Batch',
    insurer_id: insurer.id,
    insurance_number: 'MEM-BATCH-1',
    insurance_expiry_date: '2099-12-31',
  });
  const bill = await createBill(patient.id);
  const claim = await claimFor(bill.id);
  const headers = await admin();

  await request(app).get('/api/claims/export').set(headers).expect(400);
  await request(app).get('/api/claims/export?insurer_id=99999999').set(headers).expect(404);
  await request(app).get('/api/claims/export?insurer_id=abc').set(headers).expect(400);
  await request(app).get(`/api/claims/export?insurer_id=${insurer.id}`).set(await doctor()).expect(403);

  const response = await request(app).get(`/api/claims/export?insurer_id=${insurer.id}`).set(headers).expect(200);
  assert.match(response.headers['content-type'], /text\/csv/);
  assert.match(response.headers['content-disposition'], /claims-.*-draft-\d{4}-\d{2}-\d{2}\.csv/);
  assert.equal(response.headers['cache-control'], 'no-store');
  const lines = response.text.replace(/^﻿/, '').trim().split('\r\n');
  assert.equal(lines[0], 'Claim number,Bill number,Bill date,MRN,Patient,Member number,Bill total,Amount claimed,Status,Insurer reference');
  assert.equal(lines.length, 2);
  assert.ok(lines[1].startsWith(`${claim.claim_number},${bill.bill_number},`));
  assert.ok(lines[1].includes("'=CMD() Batch"), 'a name starting with = is stored as text, not run as a formula');
  assert.ok(lines[1].includes('MEM-BATCH-1'));
  assert.ok(lines[1].includes(',100,80,draft,'));

  // Once sent it is no longer in the default (draft) batch, but can be exported by status.
  await transition(claim.id, { status: 'submitted' }).expect(200);
  const draftsAfter = await request(app).get(`/api/claims/export?insurer_id=${insurer.id}`).set(headers).expect(200);
  assert.equal(draftsAfter.text.replace(/^﻿/, '').trim().split('\r\n').length, 1, 'header only');
  const submitted = await request(app).get(`/api/claims/export?insurer_id=${insurer.id}&status=submitted`).set(headers).expect(200);
  assert.equal(submitted.text.replace(/^﻿/, '').trim().split('\r\n').length, 2);

  const pdf = await request(app)
    .get(`/api/claims/export?insurer_id=${insurer.id}&status=submitted&format=pdf`)
    .set(headers)
    .buffer(true)
    .parse((response, callback) => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => callback(null, Buffer.concat(chunks)));
    })
    .expect(200);
  assert.match(pdf.headers['content-type'], /application\/pdf/);
  assert.ok(pdf.body.subarray(0, 4).equals(Buffer.from('%PDF')));
});

test('a rejected claim shortfall can be assigned to the patient once, with history and audit', async () => {
  const { patient } = await insuredPatient({ coverage_percent: 80 });
  const bill = await createBill(patient.id);
  const claim = await claimFor(bill.id);
  const headers = await admin();

  await transition(claim.id, { status: 'submitted' }).expect(200);
  await transition(claim.id, { status: 'rejected', rejection_reason: 'Not covered by plan' }).expect(200);
  await request(app).post(`/api/claims/${claim.id}/resolve-shortfall`).set(await doctor())
    .send({ resolution: 'patient', reason: 'Rejected' }).expect(403);
  await request(app).post(`/api/claims/${claim.id}/resolve-shortfall`).set(headers)
    .send({ resolution: 'other', reason: 'Rejected' }).expect(400);
  await request(app).post(`/api/claims/${claim.id}/resolve-shortfall`).set(headers)
    .send({ resolution: 'patient', reason: ' ' }).expect(400);

  const resolved = await request(app).post(`/api/claims/${claim.id}/resolve-shortfall`).set(headers)
    .send({ resolution: 'patient', reason: 'Final rejection; patient responsible' }).expect(200);
  assert.equal(resolved.body.shortfall_resolution, 'patient');
  assert.equal(resolved.body.shortfall_resolution_note, 'Final rejection; patient responsible');
  assert.equal(Number(resolved.body.patient_payable_amount), 100);
  await request(app).post(`/api/claims/${claim.id}/resolve-shortfall`).set(headers)
    .send({ resolution: 'write_off', reason: 'Already resolved' }).expect(409);
  await transition(claim.id, { status: 'submitted' }).expect(409);

  const payment = await request(app).post(`/api/billing/${bill.id}/payments`).set(headers)
    .send({ amount: 100, payment_method: 'cash' }).expect(201);
  assert.equal(payment.body.bill.payment_status, 'paid');
  const detail = await request(app).get(`/api/claims/${claim.id}`).set(headers).expect(200);
  assert.ok(detail.body.events.some(event => /Assigned to patient/.test(event.note)));
  const [audit] = await pool.query(
    "SELECT action FROM audit_log WHERE table_name = 'claims' AND record_id = ? ORDER BY id",
    [claim.id]
  );
  assert.ok(audit.some(row => row.action === 'claim.shortfall.patient'));
});

test('approved claim installments remain owed until fully received', async () => {
  const { patient } = await insuredPatient({ coverage_percent: 80 });
  const bill = await createBill(patient.id);
  const claim = await claimFor(bill.id);
  const headers = await admin();

  await transition(claim.id, { status: 'submitted' }).expect(200);
  await transition(claim.id, { status: 'approved' }).expect(200);
  await request(app).post(`/api/claims/${claim.id}/payments`).set(await doctor())
    .send({ amount: 30 }).expect(403);
  await request(app).post(`/api/claims/${claim.id}/payments`).set(headers)
    .send({ amount: 0 }).expect(400);
  await request(app).post(`/api/claims/${claim.id}/payments`).set(headers)
    .send({ amount: 81 }).expect(400);

  const first = await request(app).post(`/api/claims/${claim.id}/payments`).set(headers)
    .send({ amount: 30, note: 'First transfer' }).expect(201);
  assert.equal(first.body.status, 'approved');
  assert.equal(Number(first.body.amount_paid), 30);
  assert.equal(Number(first.body.amount_owed), 50);
  const second = await request(app).post(`/api/claims/${claim.id}/payments`).set(headers)
    .send({ amount: 50 }).expect(201);
  assert.equal(second.body.status, 'paid');
  assert.equal(Number(second.body.amount_paid), 80);
  assert.equal(Number(second.body.amount_owed), 0);
  await request(app).post(`/api/claims/${claim.id}/payments`).set(headers)
    .send({ amount: 1 }).expect(409);

  const [payments] = await pool.query(
    "SELECT amount, transaction_reference FROM payments WHERE bill_id = ? AND payment_method = 'insurance' ORDER BY id",
    [bill.id]
  );
  assert.deepEqual(payments.map(payment => Number(payment.amount)), [30, 50]);
  assert.notEqual(payments[0].transaction_reference, payments[1].transaction_reference);
});

test('a paid part-approved claim shortfall can be written off and then closes the bill balance', async () => {
  const { patient } = await insuredPatient({ coverage_percent: 80 });
  const bill = await createBill(patient.id);
  const claim = await claimFor(bill.id);
  const headers = await admin();

  await request(app).post(`/api/billing/${bill.id}/payments`).set(headers)
    .send({ amount: 20, payment_method: 'cash' }).expect(201);
  await transition(claim.id, { status: 'submitted' }).expect(200);
  await transition(claim.id, { status: 'partially_approved', amount_approved: 70 }).expect(200);
  await transition(claim.id, { status: 'paid' }).expect(200);

  const resolved = await request(app).post(`/api/claims/${claim.id}/resolve-shortfall`).set(headers)
    .send({ resolution: 'write_off', reason: 'Contract adjustment approved' }).expect(200);
  assert.equal(resolved.body.shortfall_resolution, 'write_off');
  assert.equal(Number(resolved.body.insurance_writeoff_amount), 10);
  const billAfter = await request(app).get(`/api/billing/${bill.id}`).set(headers).expect(200);
  assert.equal(billAfter.body.payment_status, 'paid');
  assert.equal(Number(billAfter.body.paid_amount), 90);
});

test('the portal shows an insured patient their own balance and never asks them for the insurer\'s share', async () => {
  const { patient } = await insuredPatient({ coverage_percent: 80 });
  const bill = await createBill(patient.id);

  const portalLogin = await request(app)
    .post('/api/portal/login')
    .send({ identifier: patient.email, portal_pin: patient.plain_pin })
    .expect(200);
  const auth = { Authorization: `Bearer ${portalLogin.body.token}` };

  const bills = await request(app).get('/api/portal/bills').set(auth).expect(200);
  const mine = bills.body.bills.find(item => item.id === bill.id);
  assert.equal(Number(mine.patient_payable_amount), 20);
  assert.equal(Number(mine.insurance_claim_amount), 80);
  assert.equal(mine.patient_balance, 20);
  assert.ok(mine.insurer_name);

  const initiated = await request(app)
    .post(`/api/portal/bills/${bill.id}/pay`)
    .set(auth)
    .send({ payment_method: 'mobile_money', phone: '0551234567', network: 'mtn', request_id: unique('portal-ins') })
    .expect(202);
  assert.equal(initiated.body.amount, 20, 'asked for the patient\'s 20, not the whole 100');
  // The charge is only pending until the patient approves it, so the 20 is
  // still owed; what matters is that it was never the whole 100.
  assert.equal(initiated.body.balance_remaining, 20);

  // An insured patient cannot record an "insurance" payment themselves.
  const selfInsurance = await request(app)
    .post(`/api/portal/bills/${bill.id}/pay`)
    .set(auth)
    .send({ payment_method: 'insurance', amount: 80, request_id: unique('portal-self') });
  assert.ok([400, 503].includes(selfInsurance.status), `unexpected ${selfInsurance.status}`);
});

test('refunding the patient\'s payment reopens their share, not the insurer\'s', async () => {
  const { patient } = await insuredPatient({ coverage_percent: 80 });
  const bill = await createBill(patient.id);
  const claim = await claimFor(bill.id);
  const headers = await admin();

  const payment = await request(app).post(`/api/billing/${bill.id}/payments`).set(headers)
    .send({ amount: 20, payment_method: 'cash' }).expect(201);
  await transition(claim.id, { status: 'submitted' }).expect(200);
  await transition(claim.id, { status: 'approved' }).expect(200);
  await transition(claim.id, { status: 'paid' }).expect(200);
  assert.equal((await patientBalanceById(pool, bill.id)).outstanding, 0);

  await request(app).post(`/api/billing/payments/${payment.body.payment.id}/refund`).set(headers)
    .send({ reason: 'Charged in error', amount: 5 }).expect(201);
  const balance = await patientBalanceById(pool, bill.id);
  assert.equal(balance.patientPaid, 15);
  assert.equal(balance.outstanding, 5, 'the patient owes the 5 back; the insurer\'s 80 is unaffected');
});


test('the dashboard shows claims waiting on insurers, and only to roles that handle claims', async () => {
  const before = await request(app).get('/api/reports/dashboard').set(await admin()).expect(200);
  const { patient } = await insuredPatient({ coverage_percent: 80 });
  const bill = await createBill(patient.id);
  const claim = await claimFor(bill.id);

  // A draft has not been sent, so it is not waiting on anyone yet.
  const draft = await request(app).get('/api/reports/dashboard').set(await admin()).expect(200);
  assert.equal(draft.body.stats.pendingClaims, before.body.stats.pendingClaims);

  await transition(claim.id, { status: 'submitted' }).expect(200);
  const sent = await request(app).get('/api/reports/dashboard').set(await admin()).expect(200);
  assert.equal(sent.body.stats.pendingClaims, before.body.stats.pendingClaims + 1);
  assert.equal(
    Math.round((sent.body.stats.pendingClaimAmount - before.body.stats.pendingClaimAmount) * 100),
    Math.round(Number(claim.amount_claimed) * 100)
  );

  const asDoctor = await request(app).get('/api/reports/dashboard').set(await doctor()).expect(200);
  assert.equal(asDoctor.body.stats.pendingClaims, null);
  assert.equal(asDoctor.body.stats.pendingClaimAmount, null);
});

test('upgrading an older database adds the insurance structure, links matching patients, and is safe to repeat', async () => {
  const headers = await admin();
  const legacy = await createPatient({ insurance_provider: 'placeholder', insurance_number: 'LEG-1' });
  const unmatched = await createPatient({ insurance_provider: 'Aetna', insurance_number: 'LEG-2' });
  const selfPay = await createBill(legacy.id);
  assert.equal(selfPay.insurer_id, null);

  // Rebuild what a database from before this feature looks like: no insurance
  // columns, no claims tables, and a patient whose provider is only typed text.
  const [keys] = await pool.query(
    `SELECT table_name AS t, constraint_name AS name FROM information_schema.key_column_usage
     WHERE table_schema = DATABASE() AND referenced_table_name = 'insurers'`
  );
  for (const key of keys) {
    if (key.t === 'claims') continue;
    await pool.query(`ALTER TABLE \`${key.t}\` DROP FOREIGN KEY \`${key.name}\``);
  }
  await pool.query('DROP TABLE claim_events');
  await pool.query('DROP TABLE claims');
  await pool.query('ALTER TABLE patients DROP COLUMN insurer_id, DROP COLUMN insurance_policy_holder, DROP COLUMN insurance_expiry_date');
  await pool.query('ALTER TABLE bills DROP COLUMN insurer_id, DROP COLUMN insurance_coverage_percent, DROP COLUMN patient_payable_amount');
  await pool.query('ALTER TABLE bill_items DROP COLUMN insurance_covered');
  await pool.query('DROP TABLE insurers');
  await pool.query('UPDATE patients SET insurance_provider = ? WHERE id = ?', ['  radiant INSURANCE ', legacy.id]);

  // Setup only wipes the database when NODE_ENV is "test"; any other value is
  // the upgrade path that real installations take.
  const run = async () => {
    process.env.NODE_ENV = 'development';
    try {
      await setupDatabase();
    } finally {
      process.env.NODE_ENV = 'test';
    }
  };
  await run();

  const [columns] = await pool.query(
    `SELECT COUNT(*) AS count FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND ((table_name = 'patients' AND column_name IN ('insurer_id','insurance_policy_holder','insurance_expiry_date'))
         OR (table_name = 'bills' AND column_name IN ('insurer_id','insurance_coverage_percent','patient_payable_amount'))
         OR (table_name = 'bill_items' AND column_name = 'insurance_covered'))`
  );
  assert.equal(Number(columns[0].count), 7);
  const [tables] = await pool.query(
    "SELECT COUNT(*) AS count FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name IN ('insurers','claims','claim_events')"
  );
  assert.equal(Number(tables[0].count), 3);

  const [[linked]] = await pool.query(
    'SELECT p.insurer_id, p.insurance_provider, i.code FROM patients p LEFT JOIN insurers i ON i.id = p.insurer_id WHERE p.id = ?',
    [legacy.id]
  );
  assert.equal(linked.code, 'RADIANT', 'matched by name, ignoring case and spaces');
  assert.equal(linked.insurance_provider, '  radiant INSURANCE ', 'the original text is left exactly as it was');
  const [[stayed]] = await pool.query('SELECT insurer_id, insurance_provider FROM patients WHERE id = ?', [unmatched.id]);
  assert.equal(stayed.insurer_id, null, 'an unrecognised provider is not guessed at');
  assert.equal(stayed.insurance_provider, 'Aetna');

  // The old bill is the patient's to pay in full, and nothing else about it moved.
  const [[bill]] = await pool.query('SELECT net_amount, patient_payable_amount, insurance_claim_amount FROM bills WHERE id = ?', [selfPay.id]);
  assert.equal(Number(bill.patient_payable_amount), Number(bill.net_amount));
  assert.equal(Number(bill.insurance_claim_amount), 0);
  const [[zero]] = await pool.query('SELECT COUNT(*) AS count FROM bills WHERE patient_payable_amount IS NULL');
  assert.equal(Number(zero.count), 0);

  // The example insurers are back, still switched off.
  const [[examples]] = await pool.query("SELECT COUNT(*) AS count, SUM(is_active) AS active FROM insurers");
  assert.equal(Number(examples.count), 6);
  assert.equal(Number(examples.active), 0);

  // An administrator's edits survive a second run, and nothing is duplicated.
  await pool.query("UPDATE insurers SET coverage_percent = 91, is_active = 1 WHERE code = 'RAMA'");
  await run();
  const [[rama]] = await pool.query("SELECT coverage_percent, is_active FROM insurers WHERE code = 'RAMA'");
  assert.equal(Number(rama.coverage_percent), 91);
  assert.equal(Number(rama.is_active), 1);
  const [[again]] = await pool.query('SELECT COUNT(*) AS count FROM insurers');
  assert.equal(Number(again.count), 6);

  // Billing works on the upgraded database.
  const insurer = await createInsurer({ coverage_percent: 80 });
  const patient = await createPatient({ insurer_id: insurer.id, insurance_expiry_date: '2099-12-31' });
  const bill2 = await createBill(patient.id);
  assert.equal(Number(bill2.insurance_claim_amount), 80);
  assert.ok(await claimFor(bill2.id));
  void headers;
});

test('a patient access code that is already taken is redrawn instead of failing the registration', async () => {
  const ids = require('../utils/ids');
  const original = ids.generateAccessCode;
  const [[taken]] = await pool.query('SELECT access_code FROM patients WHERE access_code IS NOT NULL LIMIT 1');
  let draws = 0;
  // The first draw collides with an existing code, the second is free.
  ids.generateAccessCode = () => (draws++ === 0 ? taken.access_code : original());
  try {
    await createPatient();
  } finally {
    ids.generateAccessCode = original;
  }
});
