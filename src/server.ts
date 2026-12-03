import 'reflect-metadata';
import path from 'node:path';
import fs from 'node:fs';

// Locate bundled runtime assets (public/, assets/, wiki/, workers/) relative to this file
// so the exact same code works both in source checkout and in .acde/backend/src/server.js.
const runtimeRoot = path.resolve(import.meta.dir, '../.dopame-build/runtime');

// Dopame OS always runs apps over plain local HTTP (http://acde.local) via AF_UNIX preload.
process.env.NODE_ENV = 'production';
process.env.PORT = process.env.PORT || '3000';
process.env.APP_VERSION = process.env.APP_VERSION || '5.2.2';
process.env.COOKIE_SECURE = 'false';
process.env.FORCE_HTTPS = 'false';
process.env.APP_URL = process.env.APP_URL || 'http://acde.local';
process.env.TREK_PUBLIC_DIR = path.join(runtimeRoot, 'public');
process.env.TREK_ASSETS_DIR = path.join(runtimeRoot, 'assets');
process.env.TREK_WIKI_DIR = path.join(runtimeRoot, 'wiki');
process.env.TREK_WORKERS_DIR = path.join(runtimeRoot, 'workers');

// Ensure writable data subdirectories exist under ACDE_APP_DATA before TREK boots.
const appData = process.env.ACDE_APP_DATA || process.cwd();
process.env.ACDE_APP_DATA = appData;
for (const sub of [
  'data',
  'data/logs',
  'data/tmp',
  'data/backups',
  'uploads',
  'uploads/files',
  'uploads/covers',
  'uploads/avatars',
  'uploads/photos',
  'uploads/journey',
  'uploads/places',
]) {
  fs.mkdirSync(path.join(appData, sub), { recursive: true });
}

// Start the compiled NestJS TREK server (preserves full emitDecoratorMetadata).
await import('../.dopame-build/server-dist/index.js');
