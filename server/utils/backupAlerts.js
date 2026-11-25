// Failure alerts for scheduled backups.
//
// A backup job that fails quietly is worse than none, because everyone believes
// they are covered. Every failure is logged on one recognisable line and, when
// BACKUP_ALERT_EMAIL is set, emailed. Alerting must never take the job down, so
// delivery problems are logged and swallowed.

const MAX_DETAIL = 500;

function describeError(error) {
  const parts = error instanceof AggregateError
    ? [error.message, ...error.errors.map(inner => inner.message)]
    : [error && error.message ? error.message : String(error)];
  return parts.join(' | ').slice(0, MAX_DETAIL);
}

function recipients(value = process.env.BACKUP_ALERT_EMAIL) {
  return String(value || '')
    .split(',')
    .map(address => address.trim())
    .filter(Boolean);
}

/**
 * @param {{stage:string, error:Error, logger?:Console, mailer?:object, to?:string}} details
 * @returns {Promise<{logged:true, emailed:boolean}>}
 */
async function notifyFailure({ stage, error, logger = console, mailer, to } = {}) {
  const detail = describeError(error);
  logger.error(`[backup-scheduler] ALERT: ${stage} FAILED: ${detail}`);

  const addresses = recipients(to);
  if (addresses.length === 0) {
    logger.warn('[backup-scheduler] BACKUP_ALERT_EMAIL is not set, so nobody was emailed about this failure.');
    return { logged: true, emailed: false };
  }

  try {
    const sender = mailer || require('../services/mailer');
    await sender.send({
      to: addresses.join(', '),
      subject: `[HMS] ${stage === 'backup' ? 'Scheduled backup' : `Backup ${stage}`} FAILED`,
      text: [
        `The scheduled ${stage} of the hospital database failed.`,
        '',
        `Time: ${new Date().toISOString()}`,
        `Detail: ${detail}`,
        '',
        'Until this is fixed the newest restore point is older than it should be.',
        'Check the backup service logs, then run: node server/config/mysqlBackup.js --list',
      ].join('\n'),
    });
    return { logged: true, emailed: true };
  } catch (mailError) {
    logger.error(`[backup-scheduler] Could not email the failure alert: ${describeError(mailError)}`);
    return { logged: true, emailed: false };
  }
}

module.exports = { describeError, notifyFailure, recipients };
