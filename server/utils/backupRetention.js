// Backup retention policy: which backup files to keep.
//
// "Daily + weekly" retention: keep the newest backup of each of the most recent
// `keepDaily` calendar days (UTC), plus the newest backup of each of the most
// recent `keepWeekly` weeks (weeks start on Monday, UTC). With 14 and 8 that
// is a fortnight of daily restore points and about two months of weekly ones.
//
// The policy only ever deletes files it can place in time. A file whose name
// does not carry a timestamp is kept, because a deletion rule must fail safe.

const BACKUP_NAME = /^hospital-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-(\d{3})Z-[0-9a-f]+\.sql(?:\.enc)?$/;
const DAY_MS = 24 * 60 * 60 * 1000;

function backupTime(name) {
  const match = BACKUP_NAME.exec(name);
  if (!match) return null;
  const [, year, month, day, hour, minute, second, millisecond] = match.map(Number);
  const time = Date.UTC(year, month - 1, day, hour, minute, second, millisecond);
  return Number.isNaN(time) ? null : time;
}

function dayKey(time) {
  return new Date(time).toISOString().slice(0, 10);
}

// The Monday (UTC) that starts the week containing `time`, as a YYYY-MM-DD key.
function weekKey(time) {
  const startOfDay = Date.UTC(
    new Date(time).getUTCFullYear(),
    new Date(time).getUTCMonth(),
    new Date(time).getUTCDate()
  );
  const daysSinceMonday = (new Date(startOfDay).getUTCDay() + 6) % 7;
  return dayKey(startOfDay - daysSinceMonday * DAY_MS);
}

function requireCount(name, value) {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${name} must be a whole number of 0 or more.`);
  }
}

/**
 * @param {string[]} names  backup file names (not paths)
 * @param {{keepDaily:number, keepWeekly:number, protect?:string[]}} policy
 * @returns {{keep:string[], remove:string[]}}  every input name is in exactly one list
 */
function selectBackups(names, { keepDaily, keepWeekly, protect = [] }) {
  requireCount('keepDaily', keepDaily);
  requireCount('keepWeekly', keepWeekly);

  const dated = [];
  const keep = new Set(protect);
  for (const name of names) {
    const time = backupTime(name);
    if (time === null) keep.add(name);
    else dated.push({ name, time });
  }
  dated.sort((a, b) => b.time - a.time || (a.name < b.name ? 1 : -1));

  const days = new Set();
  const weeks = new Set();
  for (const { name, time } of dated) {
    const day = dayKey(time);
    if (!days.has(day) && days.size < keepDaily) {
      days.add(day);
      keep.add(name);
    }
    const week = weekKey(time);
    if (!weeks.has(week) && weeks.size < keepWeekly) {
      weeks.add(week);
      keep.add(name);
    }
  }

  return {
    keep: names.filter(name => keep.has(name)),
    remove: names.filter(name => !keep.has(name)),
  };
}

module.exports = { backupTime, selectBackups, weekKey };
