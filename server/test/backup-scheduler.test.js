const { after, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.NODE_ENV = 'test';
const { needsCatchUp, nextRunAt, readConfig, restoreTestDue, runCycle } = require('../config/backupScheduler');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-scheduler-test-'));
after(() => fs.rmSync(directory, { recursive: true, force: true }));

const silent = { log() {}, warn() {}, error() {} };
const utc = (y, m, d, h = 0, min = 0, s = 0) => new Date(Date.UTC(y, m - 1, d, h, min, s));

test('defaults are 02:30 UTC, 14 daily, 8 weekly, weekly restore test', () => {
  const config = readConfig({});
  assert.deepEqual(
    [config.hour, config.minute, config.keepDaily, config.keepWeekly, config.restoreTest],
    [2, 30, 14, 8, 'weekly']
  );
});

test('settings are read from the environment and bad values are refused', () => {
  const config = readConfig({
    BACKUP_SCHEDULE_UTC: '23:05',
    BACKUP_KEEP_DAILY: '30',
    BACKUP_KEEP_WEEKLY: '0',
    BACKUP_RESTORE_TEST: 'DAILY',
  });
  assert.deepEqual([config.hour, config.minute, config.keepDaily, config.keepWeekly, config.restoreTest], [23, 5, 30, 0, 'daily']);
  assert.throws(() => readConfig({ BACKUP_SCHEDULE_UTC: '25:00' }), /BACKUP_SCHEDULE_UTC/);
  assert.throws(() => readConfig({ BACKUP_SCHEDULE_UTC: '2am' }), /BACKUP_SCHEDULE_UTC/);
  assert.throws(() => readConfig({ BACKUP_RESTORE_TEST: 'sometimes' }), /BACKUP_RESTORE_TEST/);
  assert.throws(() => readConfig({ BACKUP_KEEP_DAILY: '0' }), /at least 1/);
  assert.throws(() => readConfig({ BACKUP_KEEP_DAILY: '-3' }), /BACKUP_KEEP_DAILY/);
  assert.throws(() => readConfig({ BACKUP_KEEP_WEEKLY: 'many' }), /BACKUP_KEEP_WEEKLY/);
});

test('the next run is the next 02:30 UTC, never the current moment', () => {
  const schedule = { hour: 2, minute: 30 };
  assert.equal(nextRunAt(utc(2026, 11, 24, 1, 0), schedule).toISOString(), '2026-11-24T02:30:00.000Z');
  assert.equal(nextRunAt(utc(2026, 11, 24, 2, 30, 0), schedule).toISOString(), '2026-11-25T02:30:00.000Z');
  assert.equal(nextRunAt(utc(2026, 11, 24, 3, 0), schedule).toISOString(), '2026-11-25T02:30:00.000Z');
  assert.equal(nextRunAt(utc(2026, 12, 31, 23, 0), schedule).toISOString(), '2027-01-01T02:30:00.000Z');
});

test('the restore test runs on Sundays by default, always when daily, never when off', () => {
  assert.equal(restoreTestDue('weekly', utc(2026, 11, 22, 2, 30)), true); // Sunday
  assert.equal(restoreTestDue('weekly', utc(2026, 11, 24, 2, 30)), false); // Tuesday
  assert.equal(restoreTestDue('daily', utc(2026, 11, 24, 2, 30)), true);
  assert.equal(restoreTestDue('off', utc(2026, 11, 22, 2, 30)), false);
});

test('a missing or stale newest backup triggers a catch-up run on start', () => {
  const now = utc(2026, 11, 24, 10, 0);
  assert.equal(needsCatchUp(null, now), true);
  assert.equal(needsCatchUp('/b/hospital-20261124-023000-000Z-a1b2c3.sql.enc', now), false);
  assert.equal(needsCatchUp('/b/hospital-20261122-023000-000Z-a1b2c3.sql.enc', now), true);
  assert.equal(needsCatchUp('/b/hospital-unknown.sql', now), true);
});

function harness({ backupFails = false, restoreFails = false } = {}) {
  const calls = { backup: [], restore: [], notify: [] };
  return {
    calls,
    deps: {
      directory,
      logger: silent,
      config: { keepDaily: 14, keepWeekly: 8, restoreTest: 'weekly' },
      createBackup: async options => {
        calls.backup.push(options);
        if (backupFails) throw new Error('database unreachable');
        return { file: path.join(directory, 'hospital-20261122-023000-000Z-a1b2c3.sql.enc'), manifest: { size_bytes: 123 } };
      },
      runRestoreTest: async options => {
        calls.restore.push(options);
        if (restoreFails) throw new Error('table audit_log has 0 rows, expected 5');
        return { tables: 30, rows: 1234 };
      },
      notify: async details => { calls.notify.push(details); },
    },
  };
}

test('a good cycle on Sunday backs up with the retention policy, then restore-tests that backup', async () => {
  const { calls, deps } = harness();
  const result = await runCycle({ ...deps, now: utc(2026, 11, 22, 2, 30) });

  assert.equal(result.ok, true);
  assert.equal(calls.backup.length, 1);
  assert.equal(calls.backup[0].keepDaily, 14);
  assert.equal(calls.backup[0].keepWeekly, 8);
  assert.equal(calls.backup[0].requireDatabase, true);
  assert.equal(calls.restore.length, 1);
  assert.match(calls.restore[0].file, /hospital-20261122/);
  assert.equal(calls.notify.length, 0);

  const status = JSON.parse(fs.readFileSync(path.join(directory, 'scheduler-status.json'), 'utf8'));
  assert.equal(status.lastBackup.ok, true);
  assert.equal(status.lastRestoreTest.ok, true);
  assert.equal(status.lastRestoreTest.rows, 1234);
});

test('on other days the cycle backs up but does not restore-test', async () => {
  const { calls, deps } = harness();
  const result = await runCycle({ ...deps, now: utc(2026, 11, 24, 2, 30) });
  assert.equal(result.ok, true);
  assert.equal(calls.restore.length, 0);
});

test('a failed backup alerts, skips the restore test, and reports failure', async () => {
  const { calls, deps } = harness({ backupFails: true });
  const result = await runCycle({ ...deps, now: utc(2026, 11, 22, 2, 30) });

  assert.equal(result.ok, false);
  assert.equal(calls.restore.length, 0);
  assert.equal(calls.notify.length, 1);
  assert.equal(calls.notify[0].stage, 'backup');
  assert.match(calls.notify[0].error.message, /database unreachable/);
  const status = JSON.parse(fs.readFileSync(path.join(directory, 'scheduler-status.json'), 'utf8'));
  assert.equal(status.lastBackup.ok, false);
});

test('a failed restore test alerts even though the backup itself succeeded', async () => {
  const { calls, deps } = harness({ restoreFails: true });
  const result = await runCycle({ ...deps, now: utc(2026, 11, 22, 2, 30) });

  assert.equal(result.ok, false);
  assert.equal(result.backup.ok, true);
  assert.equal(calls.notify.length, 1);
  assert.equal(calls.notify[0].stage, 'restore test');
});
