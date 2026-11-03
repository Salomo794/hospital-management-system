// Minimal CSV writer for exports.
//
// Two things matter here beyond quoting:
//
// 1. Spreadsheet formula injection. A cell that starts with =, +, - or @ (or a
//    tab / carriage return) is executed as a formula when the file is opened in
//    Excel or Sheets. Patient names and notes are typed by users, so every text
//    cell that begins with one of those characters is prefixed with an
//    apostrophe, which spreadsheets treat as "this is text".
// 2. Numbers are written as numbers. A negative amount such as -5 must stay -5,
//    so only strings are neutralised, never numeric values.

const FORMULA_START = /^[=+\-@\t\r]/;

function csvCell(value) {
  if (value === null || value === undefined) return '';
  let text;
  if (typeof value === 'number' || typeof value === 'bigint') {
    text = String(value);
  } else if (value instanceof Date) {
    text = value.toISOString();
  } else {
    text = String(value);
    if (FORMULA_START.test(text)) text = `'${text}`;
  }
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function toCsv(columns, rows) {
  const header = columns.map(column => csvCell(column.label)).join(',');
  const lines = rows.map(row => columns.map(column => csvCell(row[column.key])).join(','));
  // A leading BOM makes Excel read the file as UTF-8, which matters for
  // Kinyarwanda and French names with accents.
  return `﻿${[header, ...lines].join('\r\n')}\r\n`;
}

module.exports = { csvCell, toCsv };
