'use strict';

const { randomUUID } = require('../utils/ids');

// Starting points for a Rwandan deployment, so an administrator edits a list
// rather than typing one from scratch.
//
// These are EXAMPLES, not facts. Coverage differs by scheme, plan and service,
// and it changes. Every row is therefore created inactive: a wrong percentage
// here would quietly mis-bill every insured patient, so nothing is offered at
// the front desk until an administrator has confirmed the real terms with the
// insurer and switched it on.
const EXAMPLE_NOTE = 'EXAMPLE VALUES ONLY. Confirm the real coverage with the insurer, then edit and activate.';

const DEFAULT_INSURERS = [
  { name: 'RSSB - RAMA', code: 'RAMA', type: 'national', coverage_percent: 85 },
  { name: 'Mutuelle de Sante (CBHI)', code: 'MUTUELLE', type: 'community', coverage_percent: 90 },
  { name: 'MMI (Military Medical Insurance)', code: 'MMI', type: 'national', coverage_percent: 85 },
  { name: 'Radiant Insurance', code: 'RADIANT', type: 'private', coverage_percent: 80 },
  { name: 'Sanlam Health', code: 'SANLAM', type: 'private', coverage_percent: 80 },
  { name: 'Prime Insurance', code: 'PRIME', type: 'private', coverage_percent: 80 },
];

// Idempotent: INSERT IGNORE on the unique name/code means an administrator's
// edits (or a deliberately deleted row that was re-created by hand) are never
// overwritten when setup is run again.
async function ensureDefaultInsurers(conn) {
  for (const insurer of DEFAULT_INSURERS) {
    await conn.query(
      `INSERT IGNORE INTO insurers (uuid, name, code, type, coverage_percent, notes, is_active)
       VALUES (?,?,?,?,?,?,0)`,
      [randomUUID(), insurer.name, insurer.code, insurer.type, insurer.coverage_percent, EXAMPLE_NOTE]
    );
  }
}

module.exports = { DEFAULT_INSURERS, EXAMPLE_NOTE, ensureDefaultInsurers };
