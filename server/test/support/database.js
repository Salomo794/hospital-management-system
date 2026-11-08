const { randomUUID } = require('node:crypto');

// Test files run one at a time but as separate operating-system processes, so a
// per-process semaphore does not keep them from clearing the same schema under
// each other's feet. Every holder instead takes a MySQL advisory lock on a
// connection of its own. That is released by the server when the holder exits,
// which a crashed test file relies on, and shared holders line up behind the
// exclusive ones in arrival order.
const LOCK_NAME = 'hms_test_database_migration';
const SHARED_LOCK_TIMEOUT_SECONDS = 180;
const EXCLUSIVE_LOCK_TIMEOUT_SECONDS = 600;

async function withAdvisoryLock(mode, timeoutSeconds, callback) {
  const pool = require('../../config/database');
  const holder = await pool.getConnection();
  let locked = false;
  try {
    const [rows] = await holder.query('SELECT GET_LOCK(?, ?) AS acquired', [LOCK_NAME, timeoutSeconds]);
    if (Number(rows[0]?.acquired) !== 1) {
      throw new Error(
        `Timed out after ${timeoutSeconds}s waiting for the ${mode} test database lock. `
        + 'Another HMS test process is still migrating or guarding the schema.'
      );
    }
    locked = true;
    return await callback();
  } finally {
    if (locked) {
      try {
        await holder.query('SELECT RELEASE_LOCK(?)', [LOCK_NAME]);
      } catch {
        // The connection is about to be destroyed, which releases the lock too.
        holder.destroy();
        return;
      }
    }
    holder.release();
  }
}

// Clearing, (re)creating and seeding the schema is exclusive: a concurrent
// setup would drop tables under the other process or crash into half-created
// foreign keys, which on MySQL is intermittent.
function resetAndInitialize() {
  const setupDatabase = require('../../config/setup');
  const seedDatabase = require('../../config/seed');
  const { resetAndSeed } = require('../../config/testDatabase');
  return withAdvisoryLock('exclusive', EXCLUSIVE_LOCK_TIMEOUT_SECONDS, async () => {
    const pool = require('../../config/database');
    await resetAndSeed(pool, setupDatabase, seedDatabase);
  });
}

// Any use of the database without clearing it is shared: many guarders can hold
// the schema together, but none run while it is being reset.
function useDatabase(callback) {
  return withAdvisoryLock('shared', SHARED_LOCK_TIMEOUT_SECONDS, callback);
}

function buildBeforeTests() {
  const { before } = require('node:test');
  return () => before(resetAndInitialize);
}

function buildGuard() {
  const { before, after, beforeEach } = require('node:test');
  before(() => useDatabase(async () => {
    const pool = require('../../config/database');
    await pool.isReady();
  }));
  // An exclusive reset that queued up mid-file could otherwise land between a
  // test's setup and its requests. Each test re-acquires the shared lock, and
  // file-level and test-level hooks run in that order, so the whole test body
  // (hooks included) stays inside it.
  beforeEach(() => useDatabase(() => {}));
  after(() => useDatabase(() => {
    const pool = require('../../config/database');
    return pool.close();
  }));
}

function useIsolatedSchema(prefix) {
  if (process.env.NODE_ENV !== 'test') {
    throw new Error('Isolated schemas are only allowed in tests.');
  }
  const url = new URL(process.env.TEST_DATABASE_URL);
  const suffix = randomUUID().replace(/-/g, '').slice(0, 12);
  url.pathname = `/${prefix}_${suffix}`;
  process.env.TEST_DATABASE_URL = url.toString();
}

module.exports = {
  resetAndInitialize,
  useDatabase,
  buildBeforeTests,
  buildGuard,
  useIsolatedSchema,
};
