const PLACEHOLDER_BACKUP_KEYS = new Set([
  '',
  'REPLACE_ME',
  'change-me',
  'change_this_to_a_secure_random_string',
]);

function isHttpsPublicUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      !value.endsWith('/');
  } catch {
    return false;
  }
}

function isHttpsOrigin(value) {
  try {
    const url = new URL(value);
    // Browser Origin headers contain only scheme, host and optional port.
    // Reject paths, credentials, and trailing slashes that would never match.
    return url.protocol === 'https:' && url.origin === value;
  } catch {
    return false;
  }
}

/**
 * Validate deployment settings that are required before production can handle
 * patient data. This cannot prove that a reverse proxy really terminates TLS;
 * it checks that the public URL and allowed browser origins are configured for
 * HTTPS and that password-reset mail and encrypted backups are ready.
 */
function productionReadinessErrors(env = process.env) {
  const errors = [];

  const publicUrl = String(env.PUBLIC_URL || '').trim();
  if (!isHttpsPublicUrl(publicUrl)) {
    errors.push('PUBLIC_URL must be an absolute HTTPS URL without credentials, query/hash, or a trailing slash.');
  }

  const rawOrigins = String(env.CORS_ORIGINS || '');
  const originEntries = rawOrigins.split(',').map(value => value.trim());
  const origins = originEntries.filter(Boolean);

  if (origins.length === 0) {
    errors.push('CORS_ORIGINS must contain at least one production HTTPS origin.');
  } else {
    const invalidOrigins = origins.filter(origin => !isHttpsOrigin(origin));
    if (invalidOrigins.length > 0 || originEntries.some(origin => !origin)) {
      errors.push('Every CORS_ORIGINS entry must be an HTTPS origin without a path or trailing slash; empty entries are not allowed.');
    }
  }

  for (const key of ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS']) {
    if (!String(env[key] || '').trim()) {
      errors.push(`${key} must be configured so production password resets can be delivered.`);
    }
  }

  const backupKey = String(env.BACKUP_ENCRYPTION_KEY || '').trim();
  if (PLACEHOLDER_BACKUP_KEYS.has(backupKey) || backupKey.length < 16) {
    errors.push('BACKUP_ENCRYPTION_KEY must be a non-placeholder secret of at least 16 characters, stored outside the repository.');
  }

  const databaseUrl = String(env.DATABASE_URL || '').trim();
  if (!databaseUrl) {
    errors.push('DATABASE_URL must be configured to a MySQL deployment database before production can start.');
  } else {
    try {
      const url = new URL(databaseUrl);
      if (url.protocol !== 'mysql:') {
        errors.push('DATABASE_URL must use the mysql:// scheme.');
      }
      if (!url.hostname || !url.pathname || url.pathname === '/') {
        errors.push('DATABASE_URL must include a valid MySQL host and database name.');
      }
    } catch {
      errors.push('DATABASE_URL must be a valid MySQL connection URL.');
    }
  }

  const mfaRoles = String(env.MFA_REQUIRED_ROLES || '')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean);
  if (mfaRoles.length === 0) {
    errors.push('MFA_REQUIRED_ROLES must list at least one staff role that requires multi-factor authentication (recommended: admin,doctor).');
  }

  // Drug-interaction clinical approval. Production must not serve drug-interaction
  // screening without an explicit attestation that a qualified clinical lead has
  // reviewed the imported reference. An isolated demo may opt into the bundled
  // demonstration data with ALLOW_DEMO_INTERACTIONS instead.
  const clinicalInteractionsApproved =
    String(env.CLINICAL_INTERACTIONS_APPROVED || '').trim().toLowerCase() === 'true';
  const demoInteractionsAllowed =
    String(env.ALLOW_DEMO_INTERACTIONS || '').trim().toLowerCase() === 'true';
  if (!clinicalInteractionsApproved && !demoInteractionsAllowed) {
    errors.push(
      'CLINICAL_INTERACTIONS_APPROVED must be set to true after a qualified clinical lead has '
      + 'reviewed the imported drug-interaction reference (or ALLOW_DEMO_INTERACTIONS=true for an '
      + 'isolated demo with no real patients).'
    );
  }

  return errors;
}

function assertProductionReadiness(env = process.env) {
  const errors = productionReadinessErrors(env);
  if (errors.length > 0) {
    throw new Error(
      '[production-readiness] Refusing to start with incomplete production configuration:\n' +
      errors.map(error => `  - ${error}`).join('\n') +
      '\nConfigure server/.env or the deployment environment, then restart.'
    );
  }
}

module.exports = { assertProductionReadiness, productionReadinessErrors };
