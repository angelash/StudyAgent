import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Only the absent platform-specific sharp binaries from the Windows capture can be skipped.
const nativeSharp = /^node_modules\/@img\/sharp-(?:libvips-)?(?:win32|darwin|linux|linuxmusl)-[a-z0-9]+\//;

type Pin = { path: string; sha256: string };

// Readers 24–32 recorded semver 7.8.5. Keep their original manifests immutable.
// GHSA-rfgr-cjwv-66j6 changed two files and introduced one new import in 7.8.6.
const corrections = new Map([
  ['node_modules/semver/internal/constants.js', {
    captured: '38a112baf27ceca0260082ff26ac2fd7a9861cab1af12dd65e720277f68e6ce9',
    patched: '8274b2f7ce15171895c43ef98c0da88aeeda1cf937bffe3c23893f159f3cddaa',
  }],
  ['node_modules/semver/classes/range.js', {
    captured: 'a6544485aa8575aa9854c67e2caa67726815de18a482d0ceb8a1003244de3bc1',
    patched: '301811a48b055bb62a0c49240c64cc0b701cb926b67c425758df45920ff985dc',
  }],
]);

function verify(root: string, path: string, expected: string) {
  const hash = createHash('sha256').update(readFileSync(join(root, path))).digest('hex');
  if (hash !== expected) throw Error('Reader dependency digest mismatch: ' + path);
}

export function verifyReaderDependencies(root: string, pins: readonly Pin[]) {
  // A QA snapshot has its own node_modules. Resolve against the same root as the extracted reader.
  let patched = false;
  for (const { path, sha256 } of pins) {
    if (!path.startsWith('node_modules/') || /[\\:\x00]/.test(path) ||
        path.split('/').some(part => !part || part === '.' || part === '..')) throw Error('Unsafe reader dependency');
    const native = nativeSharp.exec(path);
    if (native && !existsSync(join(root, native[0]))) continue;
    const fix = corrections.get(path);
    if (fix && sha256 === fix.captured) {
      verify(root, path, fix.patched);
      patched = true;
    } else {
      verify(root, path, sha256);
    }
  }
  if (patched) {
    verify(root, 'node_modules/semver/package.json', '0a3f93689bb0be4e2fcdabc585da62ae24695f1abefc6974d68968c8918af381');
    verify(root, 'node_modules/semver/internal/trim-comparator-whitespace.js', '828e567bc845d9d26a04f66fc442b48be3b2d8e27161733fae15325cd7ea428b');
  }
}
