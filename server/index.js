const path = require('path');
const crypto = require('crypto');
const { loadEnvironment } = require('./config/environment');
loadEnvironment();

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const pool = require('./config/database');
// Database schema/migrations. Runs at startup, before accepting traffic, and is
// safe under concurrent startup and repeated execution. See server/config/setup.js.
const runMigrations = require('./config/setup');

const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const patientRoutes = require('./routes/patients');
const doctorRoutes = require('./routes/doctors');
const appointmentRoutes = require('./routes/appointments');
const emrRoutes = require('./routes/emr');
const prescriptionRoutes = require('./routes/prescriptions');
const pharmacyRoutes = require('./routes/pharmacy');
const procurementRoutes = require('./routes/procurement');
const laboratoryRoutes = require('./routes/laboratory');
const billingRoutes = require('./routes/billing');
const insurerRoutes = require('./routes/insurers');
const claimRoutes = require('./routes/claims');
const auditRoutes = require('./routes/audit');
const { readProvenance, startupWarning } = require('./utils/safetyProvenance');
const reportRoutes = require('./routes/reports');
const notificationRoutes = require('./routes/notifications');
const admissionRoutes = require('./routes/admissions');
const aiRoutes = require('./routes/ai');
const smartRoutes = require('./routes/smart');
const portalRoutes = require('./routes/portal');
const { notFound, errorHandler } = require('./middleware/errorHandler');
const { structuredLogger } = require('./middleware/structuredLogger');

const app = express();

// Trust proxy when behind reverse proxies like Render, Railway, etc.
// This ensures req.ip reflects the original client IP.
if (process.env.NODE_ENV === 'production' || process.env.TRUST_PROXY === 'true') {
  app.set('trust proxy', 1);
}

const DEFAULT_PORT = 5000;
const JWT_PLACEHOLDER = 'change_this_to_a_secure_random_string';
const { assertProductionReadiness } = require('./config/productionReadiness');

if (!process.env.JWT_SECRET || process.env.JWT_SECRET === JWT_PLACEHOLDER || process.env.JWT_SECRET.length < 32) {
  throw new Error('[security] JWT_SECRET must be set to a unique random value of at least 32 characters.');
}

// Fail closed before accepting traffic if production-only deployment safeguards
// are not configured. Development and test environments remain unaffected.
if (process.env.NODE_ENV === 'production') {
  assertProductionReadiness(process.env);
}

const developmentOrigins = new Set(['http://localhost:3000', 'http://127.0.0.1:3000']);
const configuredOrigins = new Set(
  String(process.env.CORS_ORIGINS || '')
    .split(',')
    .map(origin => origin.trim())
    .filter(Boolean)
);
const allowedOrigins = process.env.NODE_ENV === 'production'
  ? configuredOrigins
  : new Set([...developmentOrigins, ...configuredOrigins]);

app.disable('x-powered-by');
app.use(helmet());
app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.has(origin)) return callback(null, true);
    return callback(new Error('Origin is not allowed by CORS'));
  },
  credentials: false,
}));

morgan.token('safe-url', req => req.path);
// Production logs through structuredLogger (one JSON line per request); logging
// the same request again as text would double every line.
if (process.env.NODE_ENV !== 'test' && process.env.NODE_ENV !== 'production') {
  app.use(morgan(':method :safe-url :status :res[content-length] - :response-time ms'));
}
app.use(express.json({ limit: process.env.JSON_LIMIT || '1mb' }));
app.use(express.urlencoded({ extended: true, limit: process.env.JSON_LIMIT || '1mb' }));

// Structured JSON request logging in production (stdout, log-aggregator ready).
// Morgan handles text logging in non-production environments.
app.use(structuredLogger);
app.use((req, res, next) => {
  // Honour a caller's id so a request can be traced across a proxy, but only when
  // it is a plain token: the value is echoed in a response header and written to
  // the logs, so anything else is replaced rather than trusted.
  const supplied = req.header('X-Request-ID');
  req.requestId = supplied && /^[A-Za-z0-9._-]{1,128}$/.test(supplied) ? supplied : crypto.randomUUID();
  res.setHeader('X-Request-ID', req.requestId);
  // Guard against hung requests consuming connections indefinitely.
  res.setTimeout(Number(process.env.REQUEST_TIMEOUT_MS || 30000), () => {
    if (!res.headersSent) res.status(504).json({ message: 'Request timed out' });
  });
  next();
});

app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/patients', patientRoutes);
app.use('/api/doctors', doctorRoutes);
app.use('/api/appointments', appointmentRoutes);
app.use('/api/emr', emrRoutes);
app.use('/api/prescriptions', prescriptionRoutes);
app.use('/api/pharmacy', pharmacyRoutes);
app.use('/api/procurement', procurementRoutes);
app.use('/api/laboratory', laboratoryRoutes);
app.use('/api/billing', billingRoutes);
app.use('/api/insurers', insurerRoutes);
app.use('/api/claims', claimRoutes);
app.use('/api/audit', auditRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/admissions', admissionRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/smart', smartRoutes);
app.use('/api/portal', portalRoutes);

app.get('/api/health', async (req, res) => {
  try {
    await pool.isReady();
    res.json({ status: 'OK', timestamp: new Date().toISOString() });
  } catch (_) {
    // Health checks are public operational endpoints. Do not return raw database
    // errors here: they can expose filesystem paths, schema details, or internals.
    res.status(503).json({
      status: 'UNAVAILABLE',
      message: 'Service temporarily unavailable',
    });
  }
});

app.use('/api', notFound);

if (process.env.NODE_ENV === 'production') {
  const clientDist = path.join(__dirname, '../client/dist');
  app.use(express.static(clientDist));
  app.get('*', (req, res, next) => {
    res.sendFile(path.join(clientDist, 'index.html'), error => {
      if (error) next(error);
    });
  });
}

app.use(errorHandler);

function startServer({ port = process.env.PORT || DEFAULT_PORT } = {}) {
  const server = app.listen(port, () => {
    console.log(`Hospital Management System API running on port ${port}`);
    // Said out loud on every start, not buried in a settings page. A deployment
    // running on the demonstration interaction data has to be impossible to miss.
    readProvenance(pool)
      .then(startupWarning)
      .catch(() => {
        // A failure to read the provenance must not stop the server coming up:
        // refusing to start would take patient-facing systems offline.
      });
  });

  server.on('error', error => {
    if (error.code === 'EADDRINUSE') {
      console.error(`[startup] Port ${port} is already in use. Stop the existing server or set PORT to a free port.`);
    } else {
      console.error('[startup] Unable to start server:', error.message);
    }
    process.exitCode = 1;
  });

  // Graceful shutdown: stop accepting new connections, finish in-flight
  // requests, then close the database pool. A second signal forces exit.
  let shuttingDown = false;
  const shutdown = signal => {
    if (shuttingDown) {
      process.exit(1);
    }
    shuttingDown = true;
    console.log(`[shutdown] ${signal} received, closing gracefully...`);
    server.close(() => {
      try { pool.close(); } catch (_) {}
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10000).unref();
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));

  return server;
}

if (require.main === module) {
  // Apply database migrations/schema first; only start listening once the
  // database is ready. Render Free has no pre-deploy hook, so this replaces
  // the removed render.yaml preDeployCommand. Migrations are idempotent and
  // serialized with a MySQL advisory lock, safe for concurrent startup.
  runMigrations()
    .then(() => pool.isReady())
    .then(async () => {
      const provenance = await readProvenance(pool);
      startupWarning(provenance);
      if (process.env.NODE_ENV === 'production' && !provenance.authoritative && process.env.ALLOW_DEMO_INTERACTIONS !== 'true') {
        throw new Error('[clinical-safety] Refusing to start in production with demonstration drug-interaction data. Load a licensed, reviewed interaction dataset with npm run db:interactions, or set ALLOW_DEMO_INTERACTIONS=true only for an isolated demo.');
      }
      if (process.env.NODE_ENV === 'production' && provenance.authoritative && process.env.CLINICAL_INTERACTIONS_APPROVED !== 'true' && process.env.ALLOW_DEMO_INTERACTIONS !== 'true') {
        throw new Error('[clinical-safety] Refusing to start in production with drug-interaction data that has not been clinically approved. Set CLINICAL_INTERACTIONS_APPROVED=true only after a qualified clinical lead has reviewed the imported reference.');
      }
      startServer();
    })
    .catch(error => {
      console.error(`[startup] ${error.message}`);
      process.exitCode = 1;
    });
}

module.exports = app;
module.exports.startServer = startServer;
module.exports.pool = pool;
