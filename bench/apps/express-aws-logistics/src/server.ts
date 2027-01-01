import { createApp } from './app';
import { config } from './config';
import { pool } from './db';
import { redis } from './lib/cache';

const server = createApp().listen(config.port, () => {
  console.log(`Parcelway API on port ${config.port}`);
});

function stop(signal: string) {
  console.log(`${signal} received, finishing open requests`);
  server.close(async () => {
    await pool.end();
    redis.disconnect();
    process.exit(0);
  });
}

process.on('SIGTERM', () => stop('SIGTERM'));
process.on('SIGINT', () => stop('SIGINT'));
