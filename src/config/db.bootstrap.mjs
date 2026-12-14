import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import pg from 'pg';
import DOTENV from '../constant/dotenv.constant.mjs';
import { pool, withTransaction } from './db.config.mjs';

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
 * Enable the `pgvector` extension if available on the PostgreSQL server.
 * @returns {Promise<boolean>} true if `vector` extension is active
 */
export async function ensurePgVectorExtension() {
  if (!DOTENV.PGVECTOR_ENABLED) {
    return false;
  }

  try {
    const available = await pool.query(
      "SELECT 1 FROM pg_available_extensions WHERE name = 'vector' LIMIT 1"
    );
    if (available.rowCount === 0) {
      console.warn(
        '[db] pgvector extension is not installed on this PostgreSQL server; vector search disabled.'
      );
      return false;
    }

    await pool.query('CREATE EXTENSION IF NOT EXISTS vector');
    return true;
  } catch (err) {
    console.warn('[db] Could not enable pgvector extension:', formatDbError(err));
    return false;
  }
}

/**
 * Ensure `rag_chunks.embedding` has a typed `vector(dim)` column and HNSW cosine index.
 * @param {string} schemaName
 */
async function ensureRagVectorColumnAndIndex(schemaName) {
  const dim = DOTENV.PGVECTOR_DIM;
  const colCheck = await pool.query(
    `
    SELECT format_type(a.atttypid, a.atttypmod) AS col_type
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = $1
      AND c.relname = 'rag_chunks'
      AND a.attname = 'embedding'
      AND NOT a.attisdropped
    LIMIT 1
    `,
    [schemaName]
  );

  if (colCheck.rowCount === 0) {
    await pool.query(
      `ALTER TABLE "${schemaName}".rag_chunks ADD COLUMN IF NOT EXISTS embedding vector(${dim})`
    );
  } else if (colCheck.rows[0].col_type === 'vector') {
    await pool.query(
      `ALTER TABLE "${schemaName}".rag_chunks ALTER COLUMN embedding TYPE vector(${dim})`
    );
  }

  await pool.query(
    `
    CREATE INDEX IF NOT EXISTS ix_rag_chunks_embedding_hnsw
    ON "${schemaName}".rag_chunks
    USING hnsw (embedding vector_cosine_ops)
    WHERE invalidated_at IS NULL
    `
  );
}

/**
 * Ensure the target PostgreSQL database exists (creating it if missing),
 * enable `pgvector` if available, and initialize `schema.sql` if core tables are missing.
 *
 * @returns {Promise<{ dbCreated: boolean, schemaInitialized: boolean, pgvectorActive: boolean }>}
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

  const pgvectorActive = await ensurePgVectorExtension();
  const schemaName = DOTENV.DB_SCHEMA || 'medishield';
  const tableCheck = await pool.query(`SELECT to_regclass($1) AS tbl`, [`${schemaName}.users`]);

  if (!tableCheck.rows[0]?.tbl) {
    const schemaPath = resolve(process.cwd(), 'schema.sql');
    const schemaSql = await readFile(schemaPath, 'utf8');
    await pool.query(schemaSql);
    schemaInitialized = true;
    console.log(`[db] Initialized schema "${schemaName}" from schema.sql.`);
  } else {
    const wardLink = await pool.query(
      `SELECT to_regclass($1) IS NOT NULL AS present, EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = to_regclass($1) AND conname = 'fk_reception_queue_requested_ward'
      ) AS migrated`,
      [`${schemaName}.reception_queue`]
    );
    if (wardLink.rows[0].present && !wardLink.rows[0].migrated) {
      const migration = await readFile(
        resolve('migrations/001-reception-requested-ward.sql'),
        'utf8'
      );
      await withTransaction((client) => client.query(migration));
    }
    const portalSchema = await pool.query(
      `SELECT to_regclass($1) IS NOT NULL AS present, EXISTS (
         SELECT 1 FROM pg_constraint
         WHERE conrelid = to_regclass($2) AND conname = 'fk_portal_invitation_patient'
       ) AS migrated`,
      [`${schemaName}.patient_portal_links`, `${schemaName}.invitations`]
    );
    if (portalSchema.rows[0].present && !portalSchema.rows[0].migrated) {
      const migration = await readFile(
        resolve('migrations/002-patient-portal-linking.sql'),
        'utf8'
      );
      await withTransaction(async (client) => {
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('patient-portal-migration', 0))"
        );
        await client.query(migration);
      });
    }
  }

  if (pgvectorActive) {
    await ensureRagVectorColumnAndIndex(schemaName);
  }

  return { dbCreated, schemaInitialized, pgvectorActive };
}
