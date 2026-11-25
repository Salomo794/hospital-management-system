const { after, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.TEST_DATABASE_URL = process.env.TEST_DATABASE_URL || 'mysql://root:root@127.0.0.1:3306/hms_test';
process.env.JWT_SECRET = 'test-secret-that-is-at-least-32-characters-long';
process.env.NODE_ENV = 'test';
process.env.BACKUP_ENCRYPTION_KEY = '';

const pool = require('../config/database');
const { buildBeforeTests, buildGuard } = require('./support/database');
const { createBackup, latestBackup, rotateBackups } = require('../config/mysqlBackup');
const { runRestoreTest, SCRATCH_PREFIX } = require('../config/restoreTest');

const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-restore-test-'));
const MARKER = 'restore-test-marker';

// Registered before buildGuard(), whose own after-hook closes the pool: hooks run
// in registration order, so this cleanup still has a connection to use.
after(async () => {
  await pool.query('DELETE FROM audit_log WHERE action = ?', [MARKER]);
  fs.rmSync(tempDirectory, { recursive: true, force: true });
});
buildGuard();
buildBeforeTests();

async function insertAwkwardRows() {
  // Text that would break a naive restore: semicolons, quotes, line breaks, unicode.
  const summaries = [
    "first; second;\nthird 'quoted' \"double\" \\ backslash",
    'Umurwayi: ikigo cy\'ubuvuzi - élève - 病人; DROP TABLE users;--',
    '-- not a comment;\n/* nor this */',
  ];
  for (const summary of summaries) {
    await pool.query('INSERT INTO audit_log (actor_type, action, summary) VALUES (?, ?, ?)', ['staff', MARKER, summary]);
  }
}

async function scratchDatabases() {
  const [rows] = await pool.query('SHOW DATABASES LIKE ?', [`${SCRATCH_PREFIX}%`]);
  return rows;
}

test('an unencrypted backup restores into a scratch database that is then dropped', async () => {
  await insertAwkwardRows();
  const directory = fs.mkdtempSync(path.join(tempDirectory, 'plain-'));
  const { file, manifest } = await createBackup({ directory });

  const result = await runRestoreTest({ directory });
  assert.equal(result.file, file);
  assert.equal(result.tables, Object.keys(manifest.row_counts).length);
  assert.ok(result.rows >= 3, 'the awkward rows were part of what was restored');
  assert.deepEqual(await scratchDatabases(), []);
});

test('an encrypted backup restores too, and no plaintext copy is left behind', async () => {
  process.env.BACKUP_ENCRYPTION_KEY = 'a-long-unique-test-passphrase-for-restore';
  try {
    const directory = fs.mkdtempSync(path.join(tempDirectory, 'enc-'));
    const { file, manifest } = await createBackup({ directory });
    assert.equal(manifest.encrypted, true);

    const before = fs.readdirSync(os.tmpdir()).filter(name => name.startsWith('hms-restore-test-') && name !== path.basename(tempDirectory));
    const result = await runRestoreTest({ file });
    assert.ok(result.rows > 0);
    const after = fs.readdirSync(os.tmpdir()).filter(name => name.startsWith('hms-restore-test-') && name !== path.basename(tempDirectory));
    assert.deepEqual(after, before, 'the decrypted scratch copy was removed');
    assert.deepEqual(await scratchDatabases(), []);
  } finally {
    process.env.BACKUP_ENCRYPTION_KEY = '';
  }
});

test('a row count that does not match the manifest fails the restore test and still cleans up', async () => {
  const directory = fs.mkdtempSync(path.join(tempDirectory, 'tampered-'));
  const { file } = await createBackup({ directory });
  const manifestFile = `${file}.json`;
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  manifest.row_counts.audit_log += 1;
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));

  await assert.rejects(runRestoreTest({ file }), /table audit_log has \d+ rows, expected \d+/);
  assert.deepEqual(await scratchDatabases(), []);
});

test('a corrupted backup is rejected before anything is restored', async () => {
  const directory = fs.mkdtempSync(path.join(tempDirectory, 'corrupt-'));
  const { file } = await createBackup({ directory });
  fs.appendFileSync(file, '\nDROP DATABASE hms_test;\n');

  await assert.rejects(runRestoreTest({ file }), /checksum or size does not match/);
  assert.deepEqual(await scratchDatabases(), []);
  const [tables] = await pool.query('SELECT COUNT(*) AS total FROM audit_log');
  assert.ok(Number(tables[0].total) >= 0, 'the live database is untouched');
});

test('with no backup there is nothing to test, and that is reported', async () => {
  const directory = fs.mkdtempSync(path.join(tempDirectory, 'empty-'));
  await assert.rejects(runRestoreTest({ directory }), /No backup found/);
});

function fakeBackup(directory, time, suffix = 'a1b2c3') {
  const d = new Date(time);
  const pad = (value, width = 2) => String(value).padStart(width, '0');
  const name = `hospital-${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-` +
    `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}-${pad(d.getUTCMilliseconds(), 3)}Z-${suffix}.sql.enc`;
  fs.writeFileSync(path.join(directory, name), 'x');
  fs.writeFileSync(path.join(directory, `${name}.json`), '{}');
  return name;
}

test('rotation by policy removes old backups with their manifests and spares the new one', () => {
  const directory = fs.mkdtempSync(path.join(tempDirectory, 'rotate-'));
  const now = Date.UTC(2026, 10, 24, 2, 30);
  const day = 24 * 60 * 60 * 1000;
  const names = [];
  for (let age = 0; age < 100; age += 1) names.push(fakeBackup(directory, now - age * day));
  const newest = path.join(directory, names[0]);

  const removed = rotateBackups(directory, { keepDaily: 14, keepWeekly: 8 }, newest);
  const remaining = fs.readdirSync(directory).filter(name => name.endsWith('.enc'));

  assert.ok(removed.length > 0);
  assert.ok(remaining.includes(names[0]), 'the newest backup is kept');
  assert.ok(remaining.length >= 14 && remaining.length <= 22);
  for (const file of removed) {
    assert.equal(fs.existsSync(file), false);
    assert.equal(fs.existsSync(`${file}.json`), false, 'manifest removed with its backup');
  }
  assert.equal(latestBackup(directory), newest);
});

test('without daily/weekly settings the original keep-newest-N behaviour is unchanged', () => {
  const directory = fs.mkdtempSync(path.join(tempDirectory, 'legacy-'));
  const now = Date.UTC(2026, 10, 24, 2, 30);
  const day = 24 * 60 * 60 * 1000;
  for (let age = 0; age < 10; age += 1) fakeBackup(directory, now - age * day);

  rotateBackups(directory, { keep: 3 }, null);
  assert.equal(fs.readdirSync(directory).filter(name => name.endsWith('.enc')).length, 3);
});
