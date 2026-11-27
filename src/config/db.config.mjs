import pg from 'pg';
import DOTENV from '../constant/dotenv.constant.mjs';

const { Pool } = pg;

/**
 * Build PostgreSQL Pool options from validated DOTENV constants.
 * @returns {import('pg').PoolConfig}
 */
function buildPoolConfig() {
  /** @type {import('pg').PoolConfig} */
  const poolConfig = {
    min: DOTENV.DB_POOL_MIN,
    max: DOTENV.DB_POOL_MAX,
    idleTimeoutMillis: DOTENV.DB_IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: DOTENV.DB_CONNECTION_TIMEOUT_MS,
    statement_timeout: DOTENV.DB_STATEMENT_TIMEOUT_MS,
    application_name: DOTENV.APP_NAME,
    ssl: DOTENV.DB_SSL ? { rejectUnauthorized: DOTENV.DB_SSL_REJECT_UNAUTHORIZED } : false,
  };

  if (DOTENV.DATABASE_URL) {
    poolConfig.connectionString = DOTENV.DATABASE_URL;
  } else {
    poolConfig.host = DOTENV.DB_HOST;
    poolConfig.port = DOTENV.DB_PORT;
    poolConfig.database = DOTENV.DB_NAME;
    poolConfig.user = DOTENV.DB_USER;
    poolConfig.password = DOTENV.DB_PASSWORD;
  }

  if (DOTENV.DB_SCHEMA) {
    poolConfig.options = `-c search_path=${DOTENV.DB_SCHEMA},public`;
  }

  return poolConfig;
}

export const pool = new Pool(buildPoolConfig());

pool.on('connect', (client) => {
  console.log('[db] PostgreSQL client connected.');
  client.on('error', (err) => {
    console.error('[db] PostgreSQL client error:', err.message);
  });
});

pool.on('error', (err) => {
  console.error('[db] Unexpected error on idle PostgreSQL client:', err.message);
});

/**
 * Execute a parameterized SQL query using the shared connection pool.
 * @template {import('pg').QueryResultRow} T
 * @param {string} text
 * @param {unknown[]} [params]
 * @returns {Promise<import('pg').QueryResult<T>>}
 */
export function query(text, params = []) {
  return pool.query(text, params);
}

/**
 * Execute a callback inside a PostgreSQL transaction with automatic commit/rollback.
 * @template T
 * @param {(client: import('pg').PoolClient) => Promise<T>} callback
 * @returns {Promise<T>}
 */
export async function withTransaction(callback) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackErr) {
      console.error('[db] Failed to rollback transaction:', rollbackErr.message);
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Verify PostgreSQL connectivity for readiness probes.
 * @returns {Promise<{ status: 'up' | 'down', latencyMs: number, error?: string }>}
 */
export async function checkDbHealth() {
  const startedAt = Date.now();
  try {
    await pool.query('SELECT 1');
    return {
      status: 'up',
      latencyMs: Date.now() - startedAt,
    };
  } catch (err) {
    return {
      status: 'down',
      latencyMs: Date.now() - startedAt,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Gracefully close all connections in the PostgreSQL pool.
 * @returns {Promise<void>}
 */
export async function closeDbPool() {
  await pool.end();
}

export default pool;
