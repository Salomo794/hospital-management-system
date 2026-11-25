const { test } = require('node:test');
const assert = require('node:assert/strict');
const { describeError, notifyFailure, recipients } = require('../utils/backupAlerts');

function recordingLogger() {
  const lines = { error: [], warn: [], log: [] };
  return {
    lines,
    error: message => lines.error.push(message),
    warn: message => lines.warn.push(message),
    log: message => lines.log.push(message),
  };
}

test('a failure is logged on a recognisable line and emailed to every recipient', async () => {
  const logger = recordingLogger();
  const sent = [];
  const outcome = await notifyFailure({
    stage: 'backup',
    error: new Error('disk full'),
    logger,
    to: 'admin@example.org, it@example.org ',
    mailer: { send: async message => { sent.push(message); } },
  });

  assert.deepEqual(outcome, { logged: true, emailed: true });
  assert.match(logger.lines.error[0], /\[backup-scheduler\] ALERT: backup FAILED: disk full/);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'admin@example.org, it@example.org');
  assert.equal(sent[0].subject, '[HMS] Scheduled backup FAILED');
  assert.match(sent[0].text, /disk full/);
});

test('without a recipient the failure is still logged, with a warning', async () => {
  const logger = recordingLogger();
  const outcome = await notifyFailure({ stage: 'restore test', error: new Error('x'), logger, to: '' });
  assert.deepEqual(outcome, { logged: true, emailed: false });
  assert.match(logger.lines.warn[0], /BACKUP_ALERT_EMAIL is not set/);
});

test('a broken mail server never takes the job down', async () => {
  const logger = recordingLogger();
  const outcome = await notifyFailure({
    stage: 'backup',
    error: new Error('boom'),
    logger,
    to: 'admin@example.org',
    mailer: { send: async () => { throw new Error('SMTP unreachable'); } },
  });
  assert.deepEqual(outcome, { logged: true, emailed: false });
  assert.match(logger.lines.error[1], /Could not email the failure alert: SMTP unreachable/);
});

test('error text is bounded and aggregate errors are summarised', () => {
  assert.equal(describeError(new Error('x'.repeat(2000))).length, 500);
  const combined = describeError(new AggregateError([new Error('a'), new Error('b')], 'both failed'));
  assert.match(combined, /both failed \| a \| b/);
  assert.deepEqual(recipients(' a@x.org ,, b@x.org'), ['a@x.org', 'b@x.org']);
});
