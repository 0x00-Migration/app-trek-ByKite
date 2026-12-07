import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { pathToFileURL } from 'node:url';

interface TrekWsRelayMessage {
  pid: number;
  ts: number;
  kind: 'trip' | 'user';
  tripId?: number;
  eventType?: string;
  userId?: number;
  payload: Record<string, unknown>;
  onlyUserId?: number;
}

interface TrekWsBus {
  publish: (msg: Omit<TrekWsRelayMessage, 'pid' | 'ts'>) => void;
  registerDeliver: (fn: (msg: TrekWsRelayMessage) => void) => void;
  stop: () => void;
}

type DopameGlobals = typeof globalThis & {
  __DOPAME_ATTACH_NEST_SERVER__?: (inner: http.Server, onListen?: () => void) => http.Server;
  __DOPAME_BOOT_ERROR__?: (err: unknown) => void;
  __DOPAME_TREK_WS_BUS__?: TrekWsBus;
};

// Locate bundled runtime assets (public/, assets/, wiki/, workers/, template-travel.db)
// relative to this file so the exact same code works both in source checkout and in .acde/backend/src/server.js.
const runtimeRoot = path.resolve(import.meta.dir, '../.dopame-build/runtime');

// Dopame OS always runs apps over plain local HTTP (http://acde.local) via AF_UNIX preload.
process.env.NODE_ENV = 'production';
process.env.PORT = process.env.PORT || '3000';
process.env.APP_VERSION = process.env.APP_VERSION || '5.2.2';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'warn';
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

// Fast-seed an empty pre-migrated SQLite schema on first launch to avoid running 348 migrations over FUSE.
const targetDbPath = process.env.TREK_DB_FILE || path.join(appData, 'data', 'travel.db');
const templateDbPath = path.join(runtimeRoot, 'template-travel.db');
if (targetDbPath !== ':memory:' && !fs.existsSync(targetDbPath) && fs.existsSync(templateDbPath)) {
  try {
    fs.mkdirSync(path.dirname(targetDbPath), { recursive: true });
    fs.copyFileSync(templateDbPath, targetDbPath);
  } catch (err) {
    console.warn('[trek-dopame] Failed to copy pre-migrated template DB; falling back to live migrations:', err);
  }
}

function createCrossProcessWsBus(dataDir: string): TrekWsBus {
  const relayFile = path.join(dataDir, '.dopame-ws-relay.jsonl');
  const maxBytes = 256 * 1024;
  const maxAgeMs = 15_000;
  let deliverFn: ((msg: TrekWsRelayMessage) => void) | null = null;
  let offset = 0;
  let remainder = '';
  let watcher: fs.FSWatcher | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;

  const ensureFile = () => {
    try {
      if (!fs.existsSync(relayFile)) {
        fs.writeFileSync(relayFile, '', 'utf8');
      }
      offset = fs.statSync(relayFile).size;
    } catch {
      offset = 0;
    }
  };

  const drainNewLines = () => {
    if (stopped || !deliverFn) return;
    try {
      const stat = fs.statSync(relayFile);
      if (stat.size < offset) {
        offset = 0;
        remainder = '';
      }
      if (stat.size === offset) return;
      const toRead = stat.size - offset;
      const buf = Buffer.allocUnsafe(toRead);
      const fd = fs.openSync(relayFile, 'r');
      try {
        fs.readSync(fd, buf, 0, toRead, offset);
      } finally {
        fs.closeSync(fd);
      }
      offset = stat.size;
      const text = remainder + buf.toString('utf8');
      const lines = text.split('\n');
      remainder = lines.pop() ?? '';
      const now = Date.now();
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line) as TrekWsRelayMessage;
          if (!msg || msg.pid === process.pid) continue;
          if (typeof msg.ts === 'number' && now - msg.ts > maxAgeMs) continue;
          deliverFn(msg);
        } catch {
          // Ignore malformed relay line
        }
      }
    } catch {
      // Ignore transient fs race during rotation
    }
  };

  const startWatching = () => {
    if (stopped || watcher || pollTimer) return;
    ensureFile();
    try {
      watcher = fs.watch(dataDir, (_event, filename) => {
        if (!filename || filename === '.dopame-ws-relay.jsonl') {
          drainNewLines();
        }
      });
      watcher.on('error', () => {});
    } catch {
      // Fallback to timer polling only
    }
    pollTimer = setInterval(drainNewLines, 250);
    pollTimer.unref?.();
  };

  return {
    publish(msg) {
      if (stopped) return;
      try {
        try {
          const stat = fs.statSync(relayFile);
          if (stat.size > maxBytes) {
            fs.truncateSync(relayFile, 0);
            offset = 0;
          }
        } catch {
          // File will be created by appendFileSync
        }
        const line = JSON.stringify({ ...msg, pid: process.pid, ts: Date.now() }) + '\n';
        fs.appendFileSync(relayFile, line, 'utf8');
      } catch {
        // Non-fatal in single-process or read-only edge cases
      }
    },
    registerDeliver(fn) {
      deliverFn = fn;
      startWatching();
    },
    stop() {
      stopped = true;
      deliverFn = null;
      try {
        watcher?.close();
      } catch {
        // ignore
      }
      watcher = null;
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    },
  };
}

let nestServer: http.Server | null = null;
let bootError: Error | null = null;
const pendingRequests: Array<{ req: http.IncomingMessage; res: http.ServerResponse }> = [];
const pendingUpgrades: Array<{ req: http.IncomingMessage; socket: Duplex; head: Buffer }> = [];

function startNestBoot() {
  const nestBundlePath = path.join(runtimeRoot, 'trek-nest.cjs');
  const nestUrl = pathToFileURL(nestBundlePath).href;
  void import(nestUrl).catch((err) => {
    g.__DOPAME_BOOT_ERROR__?.(err);
    console.error('Fatal: failed to load compiled TREK server module', err);
    process.exit(1);
  });
}

const frontServer = http.createServer((req, res) => {
  const rawUrl = req.url || '/';
  if (rawUrl === '/__dopame_ready' || rawUrl.startsWith('/__dopame_ready?')) {
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(
      JSON.stringify({
        ready: nestServer !== null,
        error: bootError ? bootError.message : null,
      }),
    );
    return;
  }

  if (nestServer) {
    nestServer.emit('request', req, res);
    return;
  }

  if (bootError) {
    res.writeHead(500, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(`TREK backend failed to start: ${bootError.message}`);
    return;
  }

  // Queue initial HTTP requests (including GET /) and flush them directly to NestJS as soon as it attaches (~1-2s),
  // avoiding any full-page reload that would cause acdes to recycle the backend process.
  const entry = { req, res };
  pendingRequests.push(entry);
  res.once('close', () => {
    const idx = pendingRequests.indexOf(entry);
    if (idx !== -1) pendingRequests.splice(idx, 1);
  });
});

frontServer.on('upgrade', (req, socket, head) => {
  if (nestServer) {
    nestServer.emit('upgrade', req, socket, head);
    return;
  }
  if (bootError) {
    socket.destroy();
    return;
  }
  const entry = { req, socket, head };
  pendingUpgrades.push(entry);
  socket.once('close', () => {
    const idx = pendingUpgrades.indexOf(entry);
    if (idx !== -1) pendingUpgrades.splice(idx, 1);
  });
});

const wsBus = createCrossProcessWsBus(path.join(appData, 'data'));
frontServer.on('close', () => wsBus.stop());

const g = globalThis as DopameGlobals;
g.__DOPAME_TREK_WS_BUS__ = wsBus;

g.__DOPAME_BOOT_ERROR__ = (err: unknown) => {
  bootError = err instanceof Error ? err : new Error(String(err));
  for (const { res } of pendingRequests.splice(0)) {
    if (!res.writableEnded && !res.destroyed) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(`TREK backend failed to start: ${bootError.message}`);
    }
  }
  for (const { socket } of pendingUpgrades.splice(0)) {
    if (!socket.destroyed) socket.destroy();
  }
};

g.__DOPAME_ATTACH_NEST_SERVER__ = (inner: http.Server, onListen?: () => void) => {
  nestServer = inner;
  if (typeof inner.keepAliveTimeout === 'number') {
    frontServer.keepAliveTimeout = inner.keepAliveTimeout;
  }
  if (typeof inner.headersTimeout === 'number') {
    frontServer.headersTimeout = inner.headersTimeout;
  }
  for (const { req, res } of pendingRequests.splice(0)) {
    if (!res.writableEnded && !res.destroyed) {
      inner.emit('request', req, res);
    }
  }
  for (const { req, socket, head } of pendingUpgrades.splice(0)) {
    if (!socket.destroyed) {
      inner.emit('upgrade', req, socket, head);
    }
  }
  onListen?.();
  return frontServer;
};

const listenPort = Number(process.env.PORT || '3000');
const listenHost = process.env.HOST;
await new Promise<void>((resolve, reject) => {
  const onErr = (err: Error) => {
    frontServer.off('listening', onListening);
    reject(err);
  };
  const onListening = () => {
    frontServer.off('error', onErr);
    resolve();
  };
  frontServer.once('error', onErr);
  frontServer.once('listening', onListening);
  if (listenHost) frontServer.listen(listenPort, listenHost);
  else frontServer.listen(listenPort);
});

// Start the lazy-loaded NestJS bundle immediately after port 3000 is bound so the socket accepts
// connections right away while NestJS initializes (~1-2s) and flushes any queued initial requests.
setImmediate(startNestBoot);
