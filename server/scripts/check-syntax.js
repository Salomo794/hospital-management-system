// Recursive backend JavaScript syntax checker.
//
// Walks server/ and runs `node --check` on every .js file, excluding dependency
// and build directories. Replaces the previous single-file `node --check index.js`
// so syntax errors in routes, middleware, services, configuration, or tests are
// caught before the database or test steps run.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const SERVER_ROOT = path.resolve(__dirname, '..');
const EXCLUDED_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage', '.git']);

function collectJsFiles(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (EXCLUDED_DIRS.has(entry.name)) continue;
      collectJsFiles(fullPath, acc);
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      acc.push(fullPath);
    }
  }
  return acc;
}

const files = collectJsFiles(SERVER_ROOT).sort();
let failed = 0;
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status !== 0) {
    failed += 1;
    process.stderr.write(`\nSyntax error in ${path.relative(SERVER_ROOT, file)}:\n`);
    process.stderr.write(result.stderr || result.stdout || 'unknown error');
  }
}

if (failed > 0) {
  console.error(`\nBackend syntax check failed for ${failed} of ${files.length} files.`);
  process.exit(1);
}
console.log(`Backend syntax check passed for ${files.length} files.`);