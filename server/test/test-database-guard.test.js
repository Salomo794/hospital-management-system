const { test } = require('node:test');
const assert = require('node:assert/strict');

process.env.TEST_DATABASE_URL = 'mysql://root:root@127.0.0.1:3306/hms_test';
const { validateTestDatabaseUrl } = require('../config/testDatabase');

test('accepts loopback localhost URL', () => {
  const result = validateTestDatabaseUrl('mysql://u:p@localhost:3306/hms_test');
  assert.equal(result.testDatabaseName, 'hms_test');
});

test('accepts 127.0.0.1 URL with suffix', () => {
  const result = validateTestDatabaseUrl('mysql://u:p@127.0.0.1:3306/hms_test_ci');
  assert.equal(result.testDatabaseName, 'hms_test_ci');
});

test('accepts ::1 URL', () => {
  const result = validateTestDatabaseUrl('mysql://u:p@[::1]:3306/hms_test');
  assert.equal(result.testDatabaseName, 'hms_test');
});

test('rejects remote host', () => {
  assert.throws(() => validateTestDatabaseUrl('mysql://u:p@db.example.com:3306/hms_test'), /loopback MySQL host/);
});

test('rejects production-like database name', () => {
  assert.throws(() => validateTestDatabaseUrl('mysql://u:p@127.0.0.1:3306/hospital'), /hms_test/);
});

test('rejects non-mysql protocol', () => {
  assert.throws(() => validateTestDatabaseUrl('postgres://u:p@127.0.0.1:5432/hms_test'), /MySQL/);
});

test('rejects empty URL', () => {
  assert.throws(() => validateTestDatabaseUrl(''), /dedicated MySQL test database/);
});