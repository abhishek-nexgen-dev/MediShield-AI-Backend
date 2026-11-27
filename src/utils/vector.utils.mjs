import { query } from '../config/db.config.mjs';
import DOTENV from '../constant/dotenv.constant.mjs';
import { ApiError } from './ApiError.mjs';

/**
 * Convert a numeric embedding array into a PostgreSQL `vector` literal (`"[0.1,0.2,...]"`).
 *
 * @param {number[]} values
 * @param {number} [expectedDim]
 * @returns {string}
 */
export function toPgVectorLiteral(values, expectedDim = DOTENV.PGVECTOR_DIM) {
  if (!Array.isArray(values) || values.length === 0) {
    throw new ApiError(400, 'INVALID_EMBEDDING', 'Embedding vector must be a non-empty array.');
  }

  if (expectedDim && values.length !== expectedDim) {
    throw new ApiError(
      400,
      'EMBEDDING_DIMENSION_MISMATCH',
      `Expected embedding dimension ${expectedDim}, got ${values.length}.`
    );
  }

  const sanitized = values.map((v) => {
    const num = Number(v);
    if (!Number.isFinite(num)) {
      throw new ApiError(400, 'INVALID_EMBEDDING', 'Embedding vector contains non-finite values.');
    }
    return num;
  });

  return `[${sanitized.join(',')}]`;
}

/**
 * Perform a tenant- and patient-scoped cosine similarity search over verified `rag_chunks`.
 *
 * @param {{
 *   hospitalId: string,
 *   patientLinkId: string,
 *   queryEmbedding: number[],
 *   limit?: number,
 *   minSimilarity?: number,
 * }} params
 */
export async function searchScopedRagChunks({
  hospitalId,
  patientLinkId,
  queryEmbedding,
  limit = 5,
  minSimilarity = 0,
}) {
  const vectorLiteral = toPgVectorLiteral(queryEmbedding);
  const safeLimit = Math.min(Math.max(Number.parseInt(String(limit), 10) || 5, 1), 50);

  const result = await query(
    `
    SELECT
      rc.id AS chunk_id,
      rc.document_id,
      rc.chunk_index,
      rc.chunk_text,
      rc.source_locator,
      rd.source_type,
      rd.record_version_id,
      1 - (rc.embedding <=> $1::vector) AS similarity
    FROM rag_chunks rc
    JOIN rag_documents rd
      ON rd.hospital_id = rc.hospital_id
     AND rd.id = rc.document_id
     AND rd.patient_link_id = rc.patient_link_id
    WHERE rc.hospital_id = $2
      AND rc.patient_link_id = $3
      AND rc.invalidated_at IS NULL
      AND rd.invalidated_at IS NULL
      AND rc.embedding IS NOT NULL
      AND (1 - (rc.embedding <=> $1::vector)) >= $4
    ORDER BY rc.embedding <=> $1::vector ASC
    LIMIT $5
    `,
    [vectorLiteral, hospitalId, patientLinkId, minSimilarity, safeLimit]
  );

  return result.rows;
}
