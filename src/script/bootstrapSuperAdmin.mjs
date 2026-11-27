import { ensureSuperAdminFromEnv } from '../api/v1/Platform/Platform.bootstrap.mjs';
import { ensureDatabaseAndSchema, formatDbError } from '../config/db.bootstrap.mjs';
import { closeDbPool } from '../config/db.config.mjs';

async function run() {
  try {
    await ensureDatabaseAndSchema();
    const result = await ensureSuperAdminFromEnv();
    console.log('[bootstrap:super-admin]', JSON.stringify(result));
    if (!result.created && result.reason === 'MISSING_ENV_CREDENTIALS') {
      console.error(
        '[bootstrap:super-admin] Set SUPER_ADMIN_EMAIL and SUPER_ADMIN_PASSWORD in .env first.'
      );
      process.exitCode = 1;
    }
  } catch (err) {
    console.error('[bootstrap:super-admin] Failed:', formatDbError(err));
    process.exitCode = 1;
  } finally {
    await closeDbPool();
  }
}

run();
