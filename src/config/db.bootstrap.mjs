import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import pg from 'pg';
import DOTENV from '../constant/dotenv.constant.mjs';
import { pool } from './db.config.mjs';

const { Client } = pg;

/**
 * Format any Error (including Node AggregateError) into a readable string.
 * @param {unknown} err
 * @returns {string}
 */
export function formatDbError(err) {
  if (!err) return 'Unknown error';
  if (err instanceof AggregateError || Array.isArray(/** @type {any} */ (err).errors)) {
    const inner = /** @type {any} */ (err).errors
      .map((e) => e?.message || e?.code || String(e))
      .filter(Boolean)
      .join('; ');
    return inner || err.code || err.name || 'AggregateError';
  }
  if (err instanceof Error) {
    return err.message || /** @type {any} */ (err).code || err.name;
  }
  return String(err);
}

/**
 * Resolve target database name and maintenance connection config (`postgres` DB).
 */
function getMaintenanceConfig() {
  const ssl = DOTENV.DB_SSL ? { rejectUnauthorized: DOTENV.DB_SSL_REJECT_UNAUTHORIZED } : false;

  if (DOTENV.DATABASE_URL) {
    const url = new URL(DOTENV.DATABASE_URL);
    const dbName = url.pathname.replace(/^\//, '');
    url.pathname = '/postgres';
    return {
      dbName,
      clientConfig: {
        connectionString: url.toString(),
        connectionTimeoutMillis: DOTENV.DB_CONNECTION_TIMEOUT_MS,
        ssl,
      },
    };
  }

  return {
    dbName: DOTENV.DB_NAME,
    clientConfig: {
      host: DOTENV.DB_HOST,
      port: DOTENV.DB_PORT,
      database: 'postgres',
      user: DOTENV.DB_USER,
      password: DOTENV.DB_PASSWORD,
      connectionTimeoutMillis: DOTENV.DB_CONNECTION_TIMEOUT_MS,
      ssl,
    },
  };
}

/**
 * Ensure the target PostgreSQL database exists (creating it if missing)
 * and initialize `schema.sql` if core tables are not present yet.
 *
 * @returns {Promise<{ dbCreated: boolean, schemaInitialized: boolean }>}
 */
export async function ensureDatabaseAndSchema() {
  let dbCreated = false;
  let schemaInitialized = false;

  try {
    await pool.query('SELECT 1');
  } catch (err) {
    if (/** @type {any} */ (err)?.code !== '3D000') {
      throw err;
    }

    // 3D000 = database does not exist -> create it via maintenance DB
    const { dbName, clientConfig } = getMaintenanceConfig();
    if (!dbName || !/^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(dbName)) {
      throw new Error(`Invalid database name "${dbName}" for automatic creation.`, { cause: err });
    }

    const adminClient = new Client(clientConfig);
    await adminClient.connect();
    try {
      const exists = await adminClient.query('SELECT 1 FROM pg_database WHERE datname = $1', [
        dbName,
      ]);
      if (exists.rowCount === 0) {
        await adminClient.query(`CREATE DATABASE "${dbName}"`);
        dbCreated = true;
        console.log(`[db] Created PostgreSQL database "${dbName}".`);
      }
    } finally {
      await adminClient.end();
    }
  }

  const schemaName = DOTENV.DB_SCHEMA || 'medishield';
  const tableCheck = await pool.query(`SELECT to_regclass($1) AS tbl`, [`${schemaName}.users`]);

  if (!tableCheck.rows[0]?.tbl) {
    const schemaPath = resolve(process.cwd(), 'schema.sql');
    const schemaSql = await readFile(schemaPath, 'utf8');
    await pool.query(schemaSql);
    schemaInitialized = true;
    console.log(`[db] Initialized schema "${schemaName}" from schema.sql.`);
  }

  return { dbCreated, schemaInitialized };
}
