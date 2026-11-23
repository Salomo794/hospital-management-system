const { loadEnvironment } = require('./environment');
loadEnvironment();

const fs = require('fs');
const mysql = require('mysql2/promise');
const isTestEnvironment = process.env.NODE_ENV === 'test';

if (isTestEnvironment) {
  require('./testDatabase');
}

function toMysqlDateTime(value) {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return value.toISOString().replace('T', ' ').replace('Z', '000');
  }
  if (typeof value === 'string') {
    const match = value.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(?:\.(\d+))?Z$/);
    if (match) {
      const fraction = match[3] || '';
      if (fraction.length > 6) {
        throw new Error('UTC datetime values may have no more than six fractional digits.');
      }
      return `${match[1]} ${match[2]}.${fraction.padEnd(6, '0')}`;
    }
  }
  return value;
}

function normalizeParams(params = []) {
  return params.map(param => {
    if (param === undefined || param === null) return null;
    if (typeof param === 'boolean') return param ? 1 : 0;
    return toMysqlDateTime(param);
  });
}

function mysqlDatabaseOptions(connectionUrl) {
  if (!connectionUrl) {
    throw new Error('DATABASE_URL is required. Set it to a MySQL connection URL such as ******host:3306/hospital.');
  }

  let url;
  try {
    url = new URL(connectionUrl);
  } catch {
    throw new Error('DATABASE_URL must be a valid MySQL connection URL.');
  }

  if (url.protocol !== 'mysql:') {
    throw new Error('DATABASE_URL must use the mysql:// scheme.');
  }

  const database = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
  const user = decodeURIComponent(url.username);
  if (!url.hostname || !database || !user) {
    throw new Error('DATABASE_URL must include a MySQL user, host, and database name.');
  }

  const sslEnabled = process.env.DATABASE_SSL === 'true';
  if (process.env.NODE_ENV === 'production' && !sslEnabled) {
    throw new Error('DATABASE_SSL=true is required for MySQL connections in production.');
  }
  const sslCaPath = String(process.env.DATABASE_SSL_CA || '').trim();
  return {
    host: url.hostname,
    port: url.port ? Number(url.port) : 3306,
    user,
    password: decodeURIComponent(url.password),
    database,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    allowPublicKeyRetrieval: true,
    connectTimeout: 10000,
    enableKeepAlive: true,
    timezone: 'Z',
    dateStrings: true,
    supportBigNumbers: true,
    decimalNumbers: true,
    ...(sslEnabled
      ? {
          ssl: {
            rejectUnauthorized: true,
            ...(sslCaPath ? { ca: fs.readFileSync(sslCaPath, 'utf8') } : {}),
          },
        }
      : {}),
  };
}

const configuredDatabaseUrl = String(
  isTestEnvironment ? process.env.TEST_DATABASE_URL : process.env.DATABASE_URL || ''
).trim();
let mysqlPool;
let mysqlPoolPromise;

async function ensureDatabaseExists(connectionUrl) {
  console.log('[db] Ensuring database exists...');
  const options = mysqlDatabaseOptions(connectionUrl);
  const database = options.database;
  if (!database || (!isTestEnvironment && !/^hms_test(?:_[a-z0-9_]+)?$/i.test(database))) {
    return;
  }

  const managementConnection = await mysql.createConnection({
    host: options.host,
    port: options.port,
    user: options.user,
    password: options.password,
    connectTimeout: options.connectTimeout,
    allowPublicKeyRetrieval: true,
    timezone: options.timezone,
  });

  try {
    await managementConnection.query(`CREATE DATABASE IF NOT EXISTS \`${database}\``);
  } finally {
    await managementConnection.end();
  }
}

async function ensureMysqlPool() {
  if (mysqlPool) return mysqlPool;
  if (!mysqlPoolPromise) {
    mysqlPoolPromise = (async () => {
      try {
        await ensureDatabaseExists(configuredDatabaseUrl);
        console.log('[db] Creating MySQL connection pool...');
        mysqlPool = mysql.createPool(mysqlDatabaseOptions(configuredDatabaseUrl));
        return mysqlPool;
      } catch (error) {
        mysqlPoolPromise = null;
        throw error;
      }
    })();
  }
  return mysqlPoolPromise;
}

async function setUtcTimezone(connection) {
  await connection.query("SET time_zone = '+00:00'");
}

function wrapConnection(connection) {
  return {
    connection,
    query(sql, params = []) {
      return connection.query(sql, normalizeParams(params));
    },
    beginTransaction() {
      return connection.beginTransaction();
    },
    commit() {
      return connection.commit();
    },
    rollback() {
      return connection.rollback();
    },
    destroy() {
      connection.destroy();
    },
    release() {
      connection.release();
    },
  };
}

const pool = {
  async query(sql, params = []) {
    const activePool = await ensureMysqlPool();
    const connection = await activePool.getConnection();
    try {
      await setUtcTimezone(connection);
      return await connection.query(sql, normalizeParams(params));
    } finally {
      connection.release();
    }
  },

  async getConnection() {
    const activePool = await ensureMysqlPool();
    const connection = await activePool.getConnection();
    try {
      await setUtcTimezone(connection);
      return wrapConnection(connection);
    } catch (error) {
      connection.release();
      throw error;
    }
  },

  async runTransaction(callback) {
    const activePool = await ensureMysqlPool();
    const connection = await activePool.getConnection();
    let destroyed = false;
    try {
      await setUtcTimezone(connection);
      await connection.beginTransaction();
      const result = await callback(wrapConnection(connection));
      await connection.commit();
      return result;
    } catch (error) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        connection.destroy();
        destroyed = true;
        throw new AggregateError(
          [error, rollbackError],
          'Database operation and rollback both failed.'
        );
      }
      throw error;
    } finally {
      if (!destroyed) connection.release();
    }
  },

  async isReady() {
    await pool.query('SELECT 1');
    const [tables] = await pool.query(
      `SELECT 1 FROM information_schema.tables
       WHERE table_schema = DATABASE() AND table_name = 'users'`
    );
    if (tables.length === 0) {
      throw new Error('MySQL schema is not initialized. Run npm run db:setup.');
    }
    return true;
  },

  async close() {
    if (!mysqlPool) return;
    await mysqlPool.end();
    mysqlPool = null;
    mysqlPoolPromise = null;
  },
};

module.exports = Object.assign(pool, {
  useMySQL: true,
  get mysqlPool() {
    return mysqlPool || null;
  },
  databaseOptions: mysqlDatabaseOptions,
  normalizeParams,
});
