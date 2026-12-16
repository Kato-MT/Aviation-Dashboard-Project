/* global process, console */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import ts from 'typescript';

const root = resolve(import.meta.dirname, '../..');
function verify(name, entry, target) {
  const descriptor = resolve(root, target);
  const inputs = new Map();
  function fingerprint(file) {
    if (file === descriptor || inputs.has(file)) return;
    const bytes = readFileSync(file);
    inputs.set(file, createHash('sha256').update(bytes).digest('hex'));
    if (!file.endsWith('.ts')) return;
    for (const imported of ts.preProcessFile(bytes.toString('utf8'), true, true).importedFiles) {
      if (!imported.fileName.startsWith('.'))
        throw new Error('Untracked runtime dependency: ' + imported.fileName);
      const stem = resolve(dirname(file), imported.fileName);
      const next = [
        stem + '.ts',
        resolve(stem, 'index.ts'),
        stem.endsWith('.json') ? stem : '',
      ].find((path) => path && existsSync(path));
      if (!next) throw new Error('Unresolved campaign source import: ' + imported.fileName);
      fingerprint(next);
    }
  }
  fingerprint(resolve(root, entry));
  const entries = Array.from(inputs, ([file, sha256]) => [
    relative(root, file).split(sep).join('/'),
    sha256,
  ]);
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const sha256 = createHash('sha256').update(JSON.stringify(entries)).digest('hex');
  if (process.argv[2] === '--write') {
    writeFileSync(descriptor, JSON.stringify({ sha256 }, null, 2) + '\n');
  } else if (
    process.argv.length !== 2 ||
    JSON.parse(readFileSync(descriptor, 'utf8')).sha256 !== sha256
  ) {
    throw new Error(
      name + ' identity changed. Review the source and dependencies, then regenerate with --write.',
    );
  }
  console.log(`${name} ${sha256} verified across ${entries.length} source and model inputs.`);
}

// The worker imports the generator identity. Regenerate from the inside out.
verify(
  'Campaign generator',
  'src/campaign/temporalInput.ts',
  'src/campaign/temporalGenerator.json',
);
verify(
  'Campaign runtime',
  'src/workers/temporalCampaign.worker.ts',
  'src/campaign/temporalRuntime.json',
);
