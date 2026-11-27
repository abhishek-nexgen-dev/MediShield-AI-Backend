import pg from 'pg';
import config from './config.mjs';

const { Pool } = pg;

/**
 * Build PostgreSQL Pool options from validated application configuration.
 * @returns {import('pg').PoolConfig}
 */
function buildPoolConfig() {
  const { db, app } = config;

  /** @type {import('pg').PoolConfig} */
  const poolConfig = {
    min: db.poolMin,
    max: db.poolMax,
    idleTimeoutMillis: db.idleTimeoutMs,
    connectionTimeoutMillis: db.connectionTimeoutMs,
    statement_timeout: db.statementTimeoutMs,
    application_name: app.name,
    ssl: db.ssl ? { rejectUnauthorized: db.sslRejectUnauthorized } : false,
  };

  if (db.connectionString) {
    poolConfig.connectionString = db.connectionString;
  } else {
    poolConfig.host = db.host;
    poolConfig.port = db.port;
    poolConfig.database = db.database;
    poolConfig.user = db.user;
    poolConfig.password = db.password;
  }

  if (db.schema) {
    poolConfig.options = `-c search_path=${db.schema},public`;
  }

  return poolConfig;
}

export const pool = new Pool(buildPoolConfig());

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
