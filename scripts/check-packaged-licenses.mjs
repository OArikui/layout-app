// Verify bundled third-party notices shipped in packaged app + Electron runtime licenses.
// Run in CI `package` after `npm run dist:win`. Local `npm run pack` would also work.
import { Buffer } from 'node:buffer';
import console from 'node:console';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import asar from '@electron/asar';

const root = process.cwd();
const unpacked = join(root, 'release', 'win-unpacked');
const appAsar = join(unpacked, 'resources', 'app.asar');
const appRoot = unpacked;

function fail(message) {
  console.error(`check-packaged-licenses: ${message}`);
  process.exit(1);
}

if (!existsSync(appAsar)) fail(`app.asar not found: ${appAsar}`);

const normalizedEntries = new Set(
  asar.listPackage(appAsar).map((name) => name.replace(/\\/g, '/').replace(/^\//, '')),
);

// `listPackage` lists files + dirs; check files explicitly.
const files = [...normalizedEntries];
if (!files.includes('THIRD_PARTY_NOTICES.md'))
  fail('THIRD_PARTY_NOTICES.md missing inside app.asar');
if (!files.includes('package.json')) fail('package.json missing inside app.asar');

const fontFiles = files.filter(
  (name) => name.startsWith('out/renderer/assets/') && name.endsWith('.woff2'),
);
// electron-vite emits hashed names under out/renderer/assets; require at least the seven known faces.
if (fontFiles.length < 7)
  fail(`expected bundled WOFF2 fonts in app.asar, found ${fontFiles.length}`);

let notices = '';
try {
  const extracted = asar.extractFile(appAsar, 'THIRD_PARTY_NOTICES.md');
  notices = Buffer.isBuffer(extracted) ? extracted.toString('utf8') : String(extracted);
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  fail(`could not read THIRD_PARTY_NOTICES.md from app.asar: ${message}`);
}

for (const needle of [
  'Inter',
  'Noto Sans JP',
  'JetBrains Mono',
  'Copyright (c) 2016 The Inter Project Authors',
  'Copyright 2018 The Noto Project Authors',
  'Copyright 2020 The JetBrains Mono Project Authors',
  'SIL OPEN FONT LICENSE Version 1.1',
]) {
  if (!notices.includes(needle)) fail(`THIRD_PARTY_NOTICES.md missing "${needle}"`);
}

for (const electronNotice of ['LICENSE.electron.txt', 'LICENSES.chromium.html']) {
  if (!existsSync(join(appRoot, electronNotice)))
    fail(`Electron ${electronNotice} not found in ${appRoot}`);
}

console.log('check-packaged-licenses: ok');
console.log(`  app.asar THIRD_PARTY_NOTICES.md + ${fontFiles.length} WOFF2 fonts + package.json`);
console.log('  Electron LICENSE.electron.txt + LICENSES.chromium.html');
