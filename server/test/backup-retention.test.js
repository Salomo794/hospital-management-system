const { test } = require('node:test');
const assert = require('node:assert/strict');
const { backupTime, selectBackups, weekKey } = require('../utils/backupRetention');

const DAY = 24 * 60 * 60 * 1000;

function nameAt(time, suffix = 'a1b2c3', encrypted = true) {
  const d = new Date(time);
  const pad = (value, width = 2) => String(value).padStart(width, '0');
  return `hospital-${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-` +
    `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}-${pad(d.getUTCMilliseconds(), 3)}Z-` +
    `${suffix}.sql${encrypted ? '.enc' : ''}`;
}

const NOW = Date.UTC(2026, 10, 24, 2, 30); // Tue 2026-11-24 02:30 UTC

test('backupTime reads the timestamp in the file name and ignores other files', () => {
  assert.equal(backupTime('hospital-20261124-023000-000Z-a1b2c3.sql.enc'), NOW);
  assert.equal(backupTime('hospital-20261124-023000-000Z-a1b2c3.sql'), NOW);
  assert.equal(backupTime('notes.txt'), null);
  assert.equal(backupTime('hospital-latest.sql'), null);
  assert.equal(backupTime('hospital-20261124-023000-000Z-a1b2c3.sql.json'), null);
});

test('weeks start on Monday (UTC)', () => {
  assert.equal(weekKey(Date.UTC(2026, 10, 8, 23, 59)), '2026-11-02'); // Sunday
  assert.equal(weekKey(Date.UTC(2026, 10, 9, 0, 0)), '2026-11-09'); // Monday
  assert.equal(weekKey(Date.UTC(2026, 10, 24, 2, 30)), '2026-11-23'); // Tuesday
});

test('14 daily + 8 weekly keeps a fortnight of days and about two months of weeks', () => {
  const names = [];
  for (let day = 0; day < 120; day += 1) names.push(nameAt(NOW - day * DAY));
  const { keep, remove } = selectBackups(names, { keepDaily: 14, keepWeekly: 8 });

  // Every one of the last 14 days is kept.
  for (let day = 0; day < 14; day += 1) assert.ok(keep.includes(nameAt(NOW - day * DAY)), `day ${day} kept`);
  // Nothing older than about 9 weeks survives.
  for (let day = 70; day < 120; day += 1) assert.ok(remove.includes(nameAt(NOW - day * DAY)), `day ${day} removed`);
  // Older than 14 days, at most one backup per week is kept.
  const older = keep.filter(name => backupTime(name) < NOW - 14 * DAY);
  const weeks = new Set(older.map(name => weekKey(backupTime(name))));
  assert.equal(older.length, weeks.size);
  assert.ok(older.length >= 5 && older.length <= 8);
  assert.equal(keep.length + remove.length, names.length);
});

test('several backups on one day keep only the newest of that day', () => {
  const morning = nameAt(NOW - 3 * DAY, 'aaaaaa');
  const noon = nameAt(NOW - 3 * DAY + 10 * 60 * 60 * 1000, 'bbbbbb');
  const { keep, remove } = selectBackups([morning, noon], { keepDaily: 14, keepWeekly: 0 });
  assert.deepEqual(keep, [noon]);
  assert.deepEqual(remove, [morning]);
});

test('files whose names carry no timestamp are never removed', () => {
  const odd = 'hospital-before-migration.sql';
  const recent = nameAt(NOW);
  const ancient = nameAt(NOW - 400 * DAY);
  const { keep, remove } = selectBackups([odd, recent, ancient], { keepDaily: 1, keepWeekly: 0 });
  assert.deepEqual(keep, [odd, recent]);
  assert.deepEqual(remove, [ancient]);
});

test('protected files survive even when the policy would remove them', () => {
  const old = nameAt(NOW - 400 * DAY);
  const { keep } = selectBackups([old], { keepDaily: 0, keepWeekly: 0, protect: [old] });
  assert.deepEqual(keep, [old]);
});

test('invalid counts are rejected instead of deleting by accident', () => {
  assert.throws(() => selectBackups([], { keepDaily: -1, keepWeekly: 0 }), /keepDaily/);
  assert.throws(() => selectBackups([], { keepDaily: 1, keepWeekly: 1.5 }), /keepWeekly/);
  assert.throws(() => selectBackups([], { keepDaily: Number.NaN, keepWeekly: 0 }), /keepDaily/);
});
