import { serve } from '@hono/node-server';
import { config } from './config.ts';
import { db } from './db/index.ts';
import './modules.ts';
import { startScheduler } from './scheduler/index.ts';
import { createApp } from './web/app.tsx';
import { startWorkers } from './workers/runner.ts';
import { startTelegram } from './telegram/bot.ts';

db();
const app = createApp();
startScheduler();
startWorkers();
startTelegram();

serve({ fetch: app.fetch, port: config.PORT, hostname: config.HOST }, (info) => {
  console.info(`${config.HAMDAM_NAME} is listening on http://${info.address}:${info.port}`);
});
