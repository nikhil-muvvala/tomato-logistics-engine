import { env } from './config/env.js';
import { createApp } from './app.js';
import { startDispatchWorker, stopDispatchWorker } from './workers/dispatchWorker.js';
import { pool } from './db/index.js';
import { redis } from './redis/index.js';

const app = createApp();

const server = app.listen(env.port, () => {
  console.log(`Tomato Live API listening on port ${env.port}`);
  startDispatchWorker();
});

async function shutdown() {
  console.log('Shutting down...');
  await stopDispatchWorker();
  server.close();
  await pool.end();
  await redis.quit();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
