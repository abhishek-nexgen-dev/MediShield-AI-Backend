import express from 'express';
import config from './config/config.mjs';
import { closeDbPool } from './config/db.config.mjs';
import { errorHandler, notFoundHandler } from './middleware/error.middleware.mjs';
import { requestIdMiddleware } from './middleware/requestId.middleware.mjs';
import rootRouter from './routes/index.mjs';

export function createApp() {
  const app = express();

  app.disable('x-powered-by');
  app.use(requestIdMiddleware);

  // CORS handling based on configured allowed origins
  app.use((req, res, next) => {
    const origin = req.get('origin');
    if (origin && config.cors.allowedOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, Idempotency-Key, X-Request-Id'
      );
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
    }

    if (req.method === 'OPTIONS') {
      return res.sendStatus(204);
    }

    return next();
  });

  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));

  app.use(rootRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

const app = createApp();
let server;

if (!config.app.isTest) {
  server = app.listen(config.app.port, config.app.host, () => {
    console.log(
      `[${config.app.name}] Listening on http://${config.app.host}:${config.app.port} (${config.app.env})`
    );
  });
}

async function shutdown(signal) {
  console.log(`[${config.app.name}] Received ${signal}. Shutting down gracefully...`);

  const closeServer = () =>
    new Promise((resolve, reject) => {
      if (!server) return resolve();
      server.close((err) => (err ? reject(err) : resolve()));
    });

  try {
    await closeServer();
    await closeDbPool();
    console.log(`[${config.app.name}] Shutdown complete.`);
    process.exit(0);
  } catch (err) {
    console.error(`[${config.app.name}] Error during shutdown:`, err);
    process.exit(1);
  }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

export default app;
