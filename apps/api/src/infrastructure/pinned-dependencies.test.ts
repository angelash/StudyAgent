import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { verifyReaderDependencies } from './pinned-dependencies';

const root = resolve(__dirname, '../../../..');
const range = {
  path: 'node_modules/semver/classes/range.js',
  sha256: 'a6544485aa8575aa9854c67e2caa67726815de18a482d0ceb8a1003244de3bc1',
};

it('only replaces a known archived digest at its original path', () => {
  verifyReaderDependencies(root, [range]);
  expect(() => verifyReaderDependencies(root, [{ ...range, sha256: '0'.repeat(64) }])).toThrow(/digest mismatch/);
  expect(() => verifyReaderDependencies(root, [{ ...range, path: 'node_modules/semver/index.js' }])).toThrow(/digest mismatch/);
  expect(() => verifyReaderDependencies(root, [{ ...range, path: 'node_modules/../outside' }])).toThrow(/Unsafe/);
});

it('rejects a modified helper even when the patched range parser and version match', () => {
  const dir = mkdtempSync(join(tmpdir(), 'reader-pins-'));
  try {
    const base = join(dir, 'node_modules/semver');
    mkdirSync(join(base, 'classes'), { recursive: true });
    mkdirSync(join(base, 'internal'));
    copyFileSync(join(root, range.path), join(dir, range.path));
    copyFileSync(join(root, 'node_modules/semver/package.json'), join(base, 'package.json'));
    writeFileSync(join(base, 'internal/trim-comparator-whitespace.js'), 'invalid');
    expect(() => verifyReaderDependencies(dir, [range])).toThrow(/digest mismatch: .*trim-comparator-whitespace/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
