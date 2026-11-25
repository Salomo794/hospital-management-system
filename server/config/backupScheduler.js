#!/usr/bin/env node
// Runs encrypted backups on a schedule, so nobody has to remember to.
//
//   node server/config/backupScheduler.js          run forever (the compose service)
//   node server/config/backupScheduler.js --once   one cycle, then exit (for cron)
//
// Each cycle takes a verified backup, applies the daily/weekly retention policy,
// and (weekly by default) proves the new backup restores. Any failure is logged
// on a "[backup-scheduler] ALERT" line and emailed to BACKUP_ALERT_EMAIL.
//
// Settings (environment):
//   BACKUP_SCHEDULE_UTC     time of day to run, HH:MM in UTC       (default 02:30)
//   BACKUP_KEEP_DAILY       days of one-per-day restore points     (default 14)
//   BACKUP_KEEP_WEEKLY      weeks of one-per-week restore points   (default 8)
//   BACKUP_RESTORE_TEST     daily | weekly | off                   (default weekly)
//   BACKUP_ALERT_EMAIL      who to email when a cycle fails (comma separated)
//   BACKUP_DIR              where backups live       (default server/backups/mysql)

const fs = require('fs');
const path = require('path');
const { loadEnvironment } = require('./environment');
loadEnvironment();

const backupCrypto = require('../utils/backupCrypto');
const { describeError, notifyFailure } = require('../utils/backupAlerts');

const HOUR_MS = 60 * 60 * 1000;
const CATCH_UP_AFTER_MS = 26 * HOUR_MS;
const STATUS_FILE = 'scheduler-status.json';

function readCount(env, name, fallback) {
  const raw = String(env[name] ?? '').trim();
  if (raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${name} must be a whole number of 0 or more.`);
  return value;
}

function readConfig(env = process.env) {
  const time = String(env.BACKUP_SCHEDULE_UTC || '02:30').trim();
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!match) throw new Error('BACKUP_SCHEDULE_UTC must look like 02:30 (24-hour time, UTC).');

  const restoreTest = String(env.BACKUP_RESTORE_TEST || 'weekly').trim().toLowerCase();
  if (!['daily', 'weekly', 'off'].includes(restoreTest)) {
    throw new Error('BACKUP_RESTORE_TEST must be daily, weekly or off.');
  }

  const keepDaily = readCount(env, 'BACKUP_KEEP_DAILY', 14);
  const keepWeekly = readCount(env, 'BACKUP_KEEP_WEEKLY', 8);
  if (keepDaily < 1) throw new Error('BACKUP_KEEP_DAILY must be at least 1.');

  return {
    hour: Number(match[1]),
    minute: Number(match[2]),
    keepDaily,
    keepWeekly,
    restoreTest,
    directory: env.BACKUP_DIR ? path.resolve(env.BACKUP_DIR) : undefined,
  };
}

// The next moment at or after `now` when the schedule fires (strictly after, so
// a cycle that finishes inside its own minute does not run twice).
function nextRunAt(now, { hour, minute }) {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour, minute, 0, 0));
  if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
  return next;
}

function restoreTestDue(mode, now) {
  if (mode === 'off') return false;
  if (mode === 'daily') return true;
  return now.getUTCDay() === 0; // weekly: Sundays
}

function writeStatus(directory, update) {
  try {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const file = path.join(directory, STATUS_FILE);
    let current = {};
    try {
      current = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (_) {
      // First run, or an unreadable file: start again.
    }
    fs.writeFileSync(file, `${JSON.stringify({ ...current, ...update }, null, 2)}\n`, { mode: 0o600 });
  } catch (error) {
    console.error(`[backup-scheduler] Could not write ${STATUS_FILE}: ${describeError(error)}`);
  }
}

/**
 * One backup cycle. Dependencies are injectable so the logic can be tested
 * without a database. Never throws: failures are alerted and returned.
 */
async function runCycle({
  config,
  now = new Date(),
  createBackup,
  runRestoreTest,
  notify = notifyFailure,
  directory,
  logger = console,
}) {
  const result = { backup: null, restoreTest: null, ok: true };
  const stamp = now.toISOString();

  try {
    const { file, manifest } = await createBackup({
      directory,
      label: 'scheduled',
      requireDatabase: true,
      keepDaily: config.keepDaily,
      keepWeekly: config.keepWeekly,
    });
    result.backup = { ok: true, file };
    writeStatus(directory, { lastBackup: { at: stamp, ok: true, file: path.basename(file), sizeBytes: manifest.size_bytes } });
  } catch (error) {
    result.ok = false;
    result.backup = { ok: false, error: describeError(error) };
    writeStatus(directory, { lastBackup: { at: stamp, ok: false, error: describeError(error) } });
    await notify({ stage: 'backup', error, logger });
    return result; // no point testing a restore of a backup that was not made
  }

  if (restoreTestDue(config.restoreTest, now)) {
    try {
      const test = await runRestoreTest({ directory, file: result.backup.file });
      result.restoreTest = { ok: true, tables: test.tables, rows: test.rows };
      writeStatus(directory, { lastRestoreTest: { at: stamp, ok: true, tables: test.tables, rows: test.rows } });
      logger.log(`[backup-scheduler] Restore test passed (${test.tables} tables, ${test.rows} rows).`);
    } catch (error) {
      result.ok = false;
      result.restoreTest = { ok: false, error: describeError(error) };
      writeStatus(directory, { lastRestoreTest: { at: stamp, ok: false, error: describeError(error) } });
      await notify({ stage: 'restore test', error, logger });
    }
  }
  return result;
}

// True when there is no backup, or the newest one is older than a day plus slack.
// Run on start so a server that was off at 02:30 does not skip a day.
function needsCatchUp(latestFile, now = new Date()) {
  if (!latestFile) return true;
  const { backupTime } = require('../utils/backupRetention');
  const time = backupTime(path.basename(latestFile));
  return time === null || now.getTime() - time > CATCH_UP_AFTER_MS;
}

async function main(argv = process.argv.slice(2)) {
  const once = argv.includes('--once');
  const unknown = argv.filter(arg => arg !== '--once');
  if (unknown.length > 0) throw new Error(`Unknown option "${unknown[0]}". Usage: node server/config/backupScheduler.js [--once]`);

  const config = readConfig();
  if (process.env.NODE_ENV === 'production' && !backupCrypto.isEnabled()) {
    throw new Error('Refusing to schedule backups: BACKUP_ENCRYPTION_KEY is not set, so they would contain plaintext patient data.');
  }
  if (!String(process.env.BACKUP_ALERT_EMAIL || '').trim()) {
    console.warn('[backup-scheduler] BACKUP_ALERT_EMAIL is not set. Failures will only appear in the logs.');
  }

  const pool = require('./database');
  const mysqlBackup = require('./mysqlBackup');
  const { runRestoreTest } = require('./restoreTest');
  const directory = config.directory || mysqlBackup.DEFAULT_DIRECTORY;
  const cycle = () => runCycle({
    config,
    directory,
    createBackup: mysqlBackup.createBackup,
    runRestoreTest,
  });

  if (once) {
    const result = await cycle();
    await pool.close().catch(() => {});
    if (!result.ok) process.exitCode = 1;
    return;
  }

  let timer;
  let running = Promise.resolve();
  let stopping = false;

  const schedule = () => {
    if (stopping) return;
    const next = nextRunAt(new Date(), config);
    console.log(`[backup-scheduler] Next backup at ${next.toISOString()}.`);
    timer = setTimeout(() => {
      running = cycle().then(schedule, schedule);
    }, next.getTime() - Date.now());
  };

  const stop = async signal => {
    if (stopping) return;
    stopping = true;
    console.log(`[backup-scheduler] ${signal} received; finishing any backup in progress.`);
    clearTimeout(timer);
    await running;
    await pool.close().catch(() => {});
    process.exit(process.exitCode || 0);
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));

  console.log(`[backup-scheduler] Started. Daily at ${String(config.hour).padStart(2, '0')}:${String(config.minute).padStart(2, '0')} UTC, ` +
    `keeping ${config.keepDaily} daily + ${config.keepWeekly} weekly, restore test: ${config.restoreTest}.`);

  if (needsCatchUp(mysqlBackup.latestBackup(directory))) {
    console.log('[backup-scheduler] No recent backup found; taking one now.');
    running = cycle().then(schedule, schedule);
  } else {
    schedule();
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error(`[backup-scheduler] ${error.message}`);
    process.exit(1);
  });
}

module.exports = { needsCatchUp, nextRunAt, readConfig, restoreTestDue, runCycle };
