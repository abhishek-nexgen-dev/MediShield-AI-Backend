import express from 'express';
import { ensureSuperAdminFromEnv } from './api/v1/Platform/Platform.bootstrap.mjs';
import { ensureDatabaseAndSchema, formatDbError } from './config/db.bootstrap.mjs';
import { closeDbPool } from './config/db.config.mjs';
import DOTENV from './constant/dotenv.constant.mjs';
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
    if (origin && DOTENV.CORS_ALLOWED_ORIGINS.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, Idempotency-Key, X-Request-Id, X-Hospital-Context'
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

async function initializePlatform() {
  try {
    await ensureDatabaseAndSchema();
    const result = await ensureSuperAdminFromEnv();
    if (result.created) {
      console.log(`[${DOTENV.APP_NAME}] Initial Super Admin created (${result.email}).`);
    } else if (result.reason === 'MISSING_ENV_CREDENTIALS') {
      console.warn(
        `[${DOTENV.APP_NAME}] No Super Admin found and SUPER_ADMIN_EMAIL/PASSWORD not set.`
      );
    } else if (result.reason === 'MISSING_SUPABASE_CONFIG') {
      console.warn(
        `[${DOTENV.APP_NAME}] No Super Admin found and SUPABASE_URL/SERVICE_ROLE_KEY not set.`
      );
    }
  } catch (err) {
    console.error(
      `[${DOTENV.APP_NAME}] Database/Super Admin bootstrap skipped:`,
      formatDbError(err)
    );
  }
}

if (!DOTENV.IS_TEST) {
  initializePlatform();

  server = app.listen(DOTENV.PORT, DOTENV.HOST, () => {
    console.log(
      `[${DOTENV.APP_NAME}] Listening on http://${DOTENV.HOST}:${DOTENV.PORT} (${DOTENV.APP_ENV})`
    );
  });
}

async function shutdown(signal) {
  console.log(`[${DOTENV.APP_NAME}] Received ${signal}. Shutting down gracefully...`);

  const closeServer = () =>
    new Promise((resolve, reject) => {
      if (!server) return resolve();
      server.close((err) => (err ? reject(err) : resolve()));
    });

  try {
    await closeServer();
    await closeDbPool();
    console.log(`[${DOTENV.APP_NAME}] Shutdown complete.`);
    process.exit(0);
  } catch (err) {
    console.error(`[${DOTENV.APP_NAME}] Error during shutdown:`, err);
    process.exit(1);
  }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

export default app;
