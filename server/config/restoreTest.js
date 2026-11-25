#!/usr/bin/env node
// Proves a backup can actually be restored.
//
// Verifies the newest backup (checksum, manifest, decryption), restores it into a
// scratch database on the same MySQL server, then compares every table and row
// count with the manifest written at backup time. The scratch database is always
// dropped afterwards. The live database is only ever read, never written.
//
//   npm run db:restore-test
//   node server/config/restoreTest.js --file <backup> --dir <backups folder>
//
// The MySQL user needs permission to create and drop databases named
// hms_restore_test_*. See docs/backups.md.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const mysql = require('mysql2/promise');
const { loadEnvironment } = require('./environment');
loadEnvironment();

const pool = require('./database');
const backupCrypto = require('../utils/backupCrypto');
const { sqlStatements } = require('../utils/sqlStatements');
const { DEFAULT_DIRECTORY, latestBackup, verifyBackup } = require('./mysqlBackup');

const SCRATCH_PREFIX = 'hms_restore_test_';
const SAFE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function configuredUrl() {
  return String(process.env.NODE_ENV === 'test' ? process.env.TEST_DATABASE_URL : process.env.DATABASE_URL || '').trim();
}

function serverOptions(options) {
  // Only what a single connection understands; pool settings would only warn.
  const picked = {};
  for (const key of ['host', 'port', 'user', 'password', 'ssl', 'timezone', 'dateStrings', 'supportBigNumbers', 'connectTimeout']) {
    if (options[key] !== undefined) picked[key] = options[key];
  }
  return picked;
}

function scratchName() {
  return `${SCRATCH_PREFIX}${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
}

function describeDatabaseError(error) {
  if (error && (error.code === 'ER_DBACCESS_DENIED_ERROR' || error.code === 'ER_SPECIFIC_ACCESS_DENIED_ERROR')) {
    return new Error(
      `The MySQL user is not allowed to create the scratch database (${error.message}). ` +
      `Grant it on ${SCRATCH_PREFIX}% databases, or set BACKUP_RESTORE_TEST=off. See docs/backups.md.`
    );
  }
  return error;
}

/**
 * @returns {Promise<{file:string, scratchDatabase:string, tables:number, rows:number}>}
 * @throws when the restore fails or any table or row count differs from the manifest
 */
async function runRestoreTest({ directory = DEFAULT_DIRECTORY, file } = {}) {
  const backup = file ? path.resolve(file) : latestBackup(directory);
  if (!backup) throw new Error(`No backup found in ${directory} to test.`);

  const manifest = await verifyBackup(backup);
  const expected = manifest.row_counts || {};
  const expectedTables = Object.keys(expected);
  if (expectedTables.length === 0) throw new Error('The backup manifest lists no tables; nothing to compare against.');
  for (const table of expectedTables) {
    if (!SAFE_NAME.test(table)) throw new Error(`Unsupported table name in manifest: ${table}`);
  }

  const options = pool.databaseOptions(configuredUrl());
  const scratch = scratchName();
  if (!scratch.startsWith(SCRATCH_PREFIX) || scratch === options.database) {
    throw new Error('Refusing to use that name for the scratch database.');
  }

  let scratchDirectory;
  let connection;
  let created = false;
  try {
    let sqlFile = backup;
    if (backupCrypto.looksEncrypted(backup)) {
      scratchDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-restore-test-'));
      sqlFile = path.join(scratchDirectory, 'backup.sql');
      fs.closeSync(fs.openSync(sqlFile, 'wx', 0o600));
      backupCrypto.decryptFile(backup, sqlFile);
    }

    connection = await mysql.createConnection(serverOptions(options));
    try {
      await connection.query(`CREATE DATABASE \`${scratch}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`);
    } catch (error) {
      throw describeDatabaseError(error);
    }
    created = true;
    await connection.query(`USE \`${scratch}\``);
    await connection.query("SET time_zone = '+00:00'");

    for await (const statement of sqlStatements(sqlFile)) {
      await connection.query(statement);
    }

    const problems = [];
    const [tableRows] = await connection.query(
      'SELECT TABLE_NAME AS name FROM information_schema.tables WHERE table_schema = ? AND table_type = ?',
      [scratch, 'BASE TABLE']
    );
    const restored = new Set(tableRows.map(row => row.name));
    for (const table of expectedTables) {
      if (!restored.has(table)) {
        problems.push(`table ${table} is missing after restore`);
        continue;
      }
      const [[{ total }]] = await connection.query(`SELECT COUNT(*) AS total FROM \`${table}\``);
      if (Number(total) !== expected[table]) {
        problems.push(`table ${table} has ${total} rows, expected ${expected[table]}`);
      }
    }
    for (const table of restored) {
      if (!(table in expected)) problems.push(`table ${table} was not in the backup manifest`);
    }
    if (problems.length > 0) {
      throw new Error(`Restore test FAILED for ${path.basename(backup)}: ${problems.join('; ')}`);
    }

    const rows = expectedTables.reduce((sum, table) => sum + expected[table], 0);
    return { file: backup, scratchDatabase: scratch, tables: expectedTables.length, rows };
  } finally {
    if (connection) {
      try {
        if (created && scratch.startsWith(SCRATCH_PREFIX) && scratch !== options.database) {
          await connection.query(`DROP DATABASE IF EXISTS \`${scratch}\``);
        }
      } finally {
        await connection.end().catch(() => {});
      }
    }
    if (scratchDirectory) fs.rmSync(scratchDirectory, { recursive: true, force: true });
  }
}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--file' || arg === '--dir') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new Error(`${arg} needs a value.`);
      index += 1;
      options[arg === '--file' ? 'file' : 'directory'] = path.resolve(value);
    } else {
      throw new Error(`Unknown option "${arg}". Usage: node server/config/restoreTest.js [--file <backup>] [--dir <folder>]`);
    }
  }
  return options;
}

if (require.main === module) {
  runRestoreTest(parseArgs(process.argv.slice(2)))
    .then(result => {
      console.log(`Restore test passed: ${path.basename(result.file)} restored into a scratch database; ` +
        `${result.tables} tables and ${result.rows} rows match the manifest. The scratch database was dropped.`);
    })
    .catch(error => {
      console.error(`[restore-test] ${error.message}`);
      process.exitCode = 1;
    })
    .finally(() => pool.close().catch(() => {}));
}

module.exports = { runRestoreTest, SCRATCH_PREFIX };
