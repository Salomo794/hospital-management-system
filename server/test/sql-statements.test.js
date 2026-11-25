const { after, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { sqlStatements } = require('../utils/sqlStatements');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hms-sql-split-test-'));
after(() => fs.rmSync(directory, { recursive: true, force: true }));

async function split(content) {
  const file = path.join(directory, `dump-${Math.random().toString(16).slice(2)}.sql`);
  fs.writeFileSync(file, content);
  const statements = [];
  for await (const statement of sqlStatements(file)) statements.push(statement);
  return statements;
}

test('splits statements, skips comment lines, and keeps semicolons inside quotes', async () => {
  const statements = await split([
    '-- HMS MySQL logical backup',
    '-- Database: hms',
    'SET FOREIGN_KEY_CHECKS=0;',
    '',
    "DROP TABLE IF EXISTS `t`;",
    "CREATE TABLE `t` (\n  `a` varchar(40) DEFAULT 'x;y',\n  `b` text\n) ENGINE=InnoDB;",
    "INSERT INTO `t` (`a`, `b`) VALUES ('semi;colon\\'s; \"q\"', 'line\\nbreak;\\n'),",
    "('it''s;', 'two');",
    'SET FOREIGN_KEY_CHECKS=1;',
    '',
  ].join('\n'));

  assert.equal(statements.length, 5);
  assert.equal(statements[0], 'SET FOREIGN_KEY_CHECKS=0');
  assert.match(statements[2], /DEFAULT 'x;y'/);
  assert.match(statements[3], /^INSERT INTO `t`/);
  assert.match(statements[3], /'semi;colon\\'s; "q"'/);
  assert.match(statements[3], /\('it''s;', 'two'\)$/);
  assert.equal(statements[4], 'SET FOREIGN_KEY_CHECKS=1');
});

test('a backslash before a closing quote in a backtick name does not hide the semicolon', async () => {
  const statements = await split('SELECT `a\\`;\nSELECT 2;\n');
  assert.deepEqual(statements, ['SELECT `a\\`', 'SELECT 2']);
});

test('multi-byte text survives', async () => {
  const [statement] = await split("INSERT INTO `t` VALUES ('Umurwayi w''ikigo cy''ubuvuzi - élève - 病人');\n");
  assert.match(statement, /Umurwayi.*élève.*病人/);
});

test('a truncated dump is an error, not a quiet success', async () => {
  await assert.rejects(split("INSERT INTO `t` VALUES ('unterminated"), /truncated/);
  await assert.rejects(split('SET FOREIGN_KEY_CHECKS=0;\nINSERT INTO `t` VALUES (1)'), /truncated/);
});
