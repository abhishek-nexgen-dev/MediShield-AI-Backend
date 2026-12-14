import { setTimeout as delay } from 'node:timers/promises';
import { processWhatsAppJob } from '../api/v1/WhatsApp/WhatsApp.worker.mjs';
import config from '../config/config.mjs';
import { closeDbPool } from '../config/db.config.mjs';

const controller = new AbortController();
process.once('SIGTERM', () => controller.abort());
process.once('SIGINT', () => controller.abort());

async function run() {
  if (!config.whatsapp.enabled) {
    console.log('[whatsapp] Delivery disabled.');
    return;
  }
  const once = process.argv.includes('--once');
  console.log('[whatsapp] Worker started.');
  do {
    try {
      for (let count = 0; count < 20 && !controller.signal.aborted; count += 1) {
        if (!(await processWhatsAppJob())) break;
      }
    } catch {
      console.error('[whatsapp] Worker could not complete a dispatch cycle.');
      if (once) process.exitCode = 1;
    }
    if (!once && !controller.signal.aborted) {
      await delay(5_000, undefined, { signal: controller.signal }).catch((error) => {
        if (error.name !== 'AbortError') throw error;
      });
    }
  } while (!once && !controller.signal.aborted);
}

try {
  await run();
} finally {
  await closeDbPool();
}
