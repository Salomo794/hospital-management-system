const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');

process.env.TEST_DATABASE_URL = process.env.TEST_DATABASE_URL || 'mysql://root:root@127.0.0.1:3306/hms_test';
process.env.JWT_SECRET = 'test-secret-that-is-at-least-32-characters-long';
process.env.NODE_ENV = 'test';

const app = require('../index');
const pool = require('../config/database');
const { buildBeforeTests, buildGuard } = require('./support/database');

const tokenCache = new Map();

async function login(email) {
  if (tokenCache.has(email)) return tokenCache.get(email);
  const response = await request(app).post('/api/auth/login').send({ email, password: 'password123' });
  if (response.status === 401 && response.body.mfa_required) {
    const { challenge } = response.body;
    const [rows] = await pool.query('SELECT mfa_secret FROM users WHERE email = ?', [email]);
    const otplib = require('otplib');
    const code = otplib.generateSync({ secret: rows[0].mfa_secret });
    const mfaResponse = await request(app)
      .post('/api/auth/login/mfa')
      .send({ email, code, challenge })
      .expect(200);
    tokenCache.set(email, mfaResponse.body.token);
    return mfaResponse.body.token;
  }
  tokenCache.set(email, response.body.token);
  return response.body.token;
}

buildBeforeTests();

test('auth boundary: seed is available', async () => {
  const token = await login('admin@hospital.com');
  assert.ok(token);
});

buildGuard();

const ROLES = {
  admin: 'admin@hospital.com',
  doctor: 'doctor@hospital.com',
  nurse: 'nurse@hospital.com',
  receptionist: 'receptionist@hospital.com',
  pharmacist: 'pharmacist@hospital.com',
  labtech: 'labtech@hospital.com',
};

// Unauthenticated access to protected endpoints must be rejected.
const PROTECTED_GETS = [
  '/api/patients',
  '/api/doctors',
  '/api/appointments',
  '/api/billing',
  '/api/pharmacy/medicines',
  '/api/laboratory/orders',
  '/api/procurement/orders',
  '/api/audit',
  '/api/users',
  '/api/reports/dashboard',
];

for (const path of PROTECTED_GETS) {
  test(`unauthenticated GET ${path} returns 401`, async () => {
    const res = await request(app).get(path);
    assert.equal(res.status, 401, `${path} should require authentication`);
  });
}

// Admin-only endpoints must reject non-admin roles.
const ADMIN_ONLY_GETS = ['/api/audit', '/api/users', '/api/audit/actions'];
for (const role of ['doctor', 'nurse', 'receptionist', 'pharmacist', 'labtech']) {
  for (const path of ADMIN_ONLY_GETS) {
    test(`${role} cannot GET ${path} (403)`, async () => {
      const token = await login(ROLES[role]);
      const res = await request(app).get(path).set('Authorization', `Bearer ${token}`);
      assert.equal(res.status, 403, `${role} should not access ${path}`);
    });
  }
}

// Non-clinical roles must not list patients.
for (const role of ['pharmacist', 'labtech']) {
  test(`${role} cannot list patients (403)`, async () => {
    const token = await login(ROLES[role]);
    const res = await request(app).get('/api/patients').set('Authorization', `Bearer ${token}`);
    assert.equal(res.status, 403, `${role} should not list patients`);
  });
}

// Pharmacist/lab tech must not access billing.
for (const role of ['pharmacist', 'labtech', 'nurse']) {
  test(`${role} cannot list bills (403)`, async () => {
    const token = await login(ROLES[role]);
    const res = await request(app).get('/api/billing').set('Authorization', `Bearer ${token}`);
    assert.equal(res.status, 403, `${role} should not access billing`);
  });
}

// Billing roles must not access pharmacy mutations.
for (const role of ['receptionist', 'nurse']) {
  test(`${role} cannot create a medicine (403)`, async () => {
    const token = await login(ROLES[role]);
    const res = await request(app)
      .post('/api/pharmacy/medicines')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'X', generic_name: 'X', category: 'other', unit_price: 1, stock_quantity: 1, min_stock_level: 1 });
    assert.equal(res.status, 403, `${role} should not create medicines`);
  });
}

// Procurement restricted to admin/pharmacist.
for (const role of ['doctor', 'nurse', 'receptionist', 'labtech']) {
  test(`${role} cannot list procurement orders (403)`, async () => {
    const token = await login(ROLES[role]);
    const res = await request(app).get('/api/procurement/orders').set('Authorization', `Bearer ${token}`);
    assert.equal(res.status, 403, `${role} should not access procurement`);
  });
}

// Lab results entry restricted to lab_technician/admin.
for (const role of ['nurse', 'receptionist', 'pharmacist']) {
  test(`${role} cannot enter lab results (403)`, async () => {
    const token = await login(ROLES[role]);
    const res = await request(app)
      .put('/api/laboratory/orders/1/results')
      .set('Authorization', `Bearer ${token}`)
      .send({ results: [] });
    // 404/400 acceptable if order missing, but 403 expected for role
    assert.ok([403, 404].includes(res.status), `${role} should not enter lab results (got ${res.status})`);
  });
}


// Non-admin cannot modify or deactivate user accounts (admin-only).
for (const role of ['doctor', 'nurse', 'receptionist', 'pharmacist', 'labtech']) {
  test(${role} cannot update a user account (403), async () => {
    const token = await login(ROLES[role]);
    const res = await request(app)
      .put('/api/users/1')
      .set('Authorization', Bearer )
      .send({ first_name: 'Hacked' });
    assert.equal(res.status, 403, ${role} should not update users);
  });
  test(${role} cannot deactivate a user account (403), async () => {
    const token = await login(ROLES[role]);
    const res = await request(app).delete('/api/users/2').set('Authorization', Bearer );
    assert.equal(res.status, 403, ${role} should not deactivate users);
  });
}

// Non-admin cannot read the audit log.
for (const role of ['doctor', 'nurse', 'receptionist', 'pharmacist', 'labtech']) {
  test(${role} cannot read the audit log (403), async () => {
    const token = await login(ROLES[role]);
    const res = await request(app).get('/api/audit').set('Authorization', Bearer );
    assert.equal(res.status, 403, ${role} should not read audit log);
  });
}