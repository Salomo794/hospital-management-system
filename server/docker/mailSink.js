'use strict';

/**
 * Minimal SMTP sink for the single-container demo deployment.
 *
 * The application refuses to start in production without SMTP_HOST/SMTP_USER/
 * SMTP_PASS (see config/productionReadiness.js) so that password-reset mail can
 * never silently disappear. This process is a real SMTP endpoint for that
 * configuration: it accepts a message, writes it to a spool directory and logs
 * the recipient. It does NOT relay anything to the internet.
 *
 * Consequence, stated plainly: reset links produced by this deployment are
 * captured in the spool, not delivered to a real inbox. Point SMTP_HOST,
 * SMTP_PORT, SMTP_USER and SMTP_PASS at a real mail provider to deliver them.
 */

const net = require('net');
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');

const PORT = Number(process.env.SMTP_SINK_PORT || process.env.SMTP_PORT || 1025);
const HOST = process.env.SMTP_SINK_HOST || '127.0.0.1';
const SPOOL = process.env.SMTP_SINK_DIR || path.join(__dirname, '..', 'mail-spool');

fs.mkdirSync(SPOOL, { recursive: true });

function handleConnection(socket) {
  let buffer = '';
  let inData = false;
  let messageLines = [];
  let envelope = { from: '', recipients: [] };

  const send = line => socket.write(`${line}\r\n`);

  const reset = () => {
    messageLines = [];
    envelope = { from: '', recipients: [] };
  };

  const capture = () => {
    const raw = messageLines.join('\r\n');
    const file = path.join(SPOOL, `${Date.now()}-${randomUUID().slice(0, 8)}.eml`);
    fs.writeFileSync(file, raw);
    const subjectLine = raw.split(/\r?\n/).find(line => /^subject:/i.test(line));
    console.log(
      `[smtp-sink] captured ${envelope.recipients.join(', ') || 'unknown recipient'}` +
        `${subjectLine ? ` (${subjectLine.slice(8).trim()})` : ''} -> ${file}`
    );
    reset();
  };

  send('220 hms-demo ESMTP local sink');

  socket.on('data', chunk => {
    buffer += chunk.toString('utf8');

    let index;
    while ((index = buffer.indexOf('\r\n')) !== -1) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);

      if (inData) {
        if (line === '.') {
          inData = false;
          capture();
          send('250 2.0.0 Message accepted for local capture');
        } else {
          // SMTP dot-stuffing: a leading ".." represents a literal ".".
          messageLines.push(line.startsWith('..') ? line.slice(1) : line);
        }
        continue;
      }

      const [verbRaw, ...rest] = line.split(' ');
      const verb = verbRaw.toUpperCase();
      const argument = rest.join(' ');

      if (verb === 'EHLO') {
        // Only PLAIN is advertised: it is a single-command exchange, so the sink
        // does not have to track multi-step LOGIN state.
        socket.write('250-hms-demo\r\n250-AUTH PLAIN\r\n250-8BITMIME\r\n250 SIZE 10485760\r\n');
      } else if (verb === 'HELO') {
        send('250 hms-demo');
      } else if (verb === 'AUTH') {
        send('235 2.7.0 Authentication successful');
      } else if (verb === 'MAIL') {
        envelope.from = argument;
        send('250 2.1.0 Ok');
      } else if (verb === 'RCPT') {
        envelope.recipients.push(argument.replace(/^to:/i, '').trim());
        send('250 2.1.5 Ok');
      } else if (verb === 'DATA') {
        inData = true;
        send('354 End data with <CR><LF>.<CR><LF>');
      } else if (verb === 'RSET') {
        reset();
        send('250 2.0.0 Ok');
      } else if (verb === 'NOOP') {
        send('250 2.0.0 Ok');
      } else if (verb === 'QUIT') {
        send('221 2.0.0 Bye');
        socket.end();
      } else {
        send('250 2.0.0 Ok');
      }
    }
  });

  // A probe or a dropped connection must not take the sink down.
  socket.on('error', () => {});
}

const server = net.createServer(handleConnection);
server.on('error', error => {
  console.error('[smtp-sink] failed to start:', error.message);
  process.exitCode = 1;
});
server.listen(PORT, HOST, () => {
  console.log(`[smtp-sink] listening on ${HOST}:${PORT}; messages spool to ${SPOOL}`);
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
