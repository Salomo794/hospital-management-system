// Splits a SQL dump into statements without loading the whole file.
//
// A statement ends at a semicolon that is not inside a quoted string or
// identifier. The backup writer escapes every value with mysql's escaper, so a
// semicolon inside data is always inside quotes, but it can be followed by a
// line break in table definitions, so splitting on ";\n" would be wrong.
//
// Comment lines ("-- ...") are skipped. A truncated dump, one that ends in the
// middle of a statement, throws instead of silently dropping its tail.

const fs = require('fs');

async function* sqlStatements(file) {
  let statement = '';
  let quote = null;
  let escaped = false;
  let inComment = false;
  let previous = '';

  for await (const chunk of fs.createReadStream(file, { encoding: 'utf8', highWaterMark: 1 << 20 })) {
    for (let index = 0; index < chunk.length; index += 1) {
      const character = chunk[index];

      if (inComment) {
        if (character === '\n') inComment = false;
        previous = '';
        continue;
      }

      if (quote) {
        statement += character;
        if (escaped) escaped = false;
        else if (character === '\\' && quote !== '`') escaped = true;
        else if (character === quote) quote = null;
        continue;
      }

      if (character === '-' && previous === '-' && statement.trim() === '-') {
        // "--" at the start of a statement is a comment line.
        statement = '';
        inComment = true;
        previous = '';
        continue;
      }
      previous = character;

      if (character === ';') {
        const text = statement.trim();
        statement = '';
        if (text) yield text;
      } else {
        if (character === "'" || character === '"' || character === '`') quote = character;
        statement += character;
      }
    }
  }

  if (quote || statement.trim()) {
    throw new Error('The SQL dump ends in the middle of a statement; it looks truncated.');
  }
}

module.exports = { sqlStatements };
