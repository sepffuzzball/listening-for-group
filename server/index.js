import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createAbs } from './abs.js';
import { createApp } from './app.js';
import { createOidc } from './oidc.js';

const dataDir = resolve(process.env.DATA_DIR || './data');
mkdirSync(dataDir, { recursive: true });
const db = new DatabaseSync(join(dataDir, 'app.db'));

const abs = createAbs(process.env.ABS_URL);
const secure = process.env.COOKIE_SECURE === 'true';
const oidc = createOidc(
  process.env.LFG_PUBLIC_URL,
  process.env.ABS_PUBLIC_URL || process.env.ABS_URL
);
const app = createApp({ abs, db, secure, oidc });

let port = 3000;
if (process.env.PORT !== undefined && process.env.PORT !== '') {
  const parsed = Number(process.env.PORT);
  if (Number.isFinite(parsed) && parsed >= 0) port = parsed;
}

const server = app.listen(port, () => {
  console.log(`Listening on port ${port}`);
});

let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  let finished = false;
  const cleanup = () => {
    if (finished) return;
    finished = true;
    try { app.locals.closeSessions?.(); } catch {}
    try { app.locals.rooms?.close?.(); } catch {}
    try { db.close(); } catch {}
  };
  server.close(() => {
    cleanup();
    process.exit(0);
  });
  if (typeof server.closeIdleConnections === 'function') {
    server.closeIdleConnections();
  }
  const force = setTimeout(() => {
    cleanup();
    process.exit(0);
  }, 5000);
  if (typeof force.unref === 'function') force.unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

export { app, server, db };
