/**
 * Send a standardized JSON success response: `{ data, meta: { requestId } }`.
 *
 * @param {import('express').Response} res
 * @param {number} statusCode
 * @param {unknown} data
 * @param {Record<string, unknown>} [extraMeta]
 */
export function sendSuccess(res, statusCode, data, extraMeta = {}) {
  const requestId = res.req?.requestId;
  return res.status(statusCode).json({
    data,
    meta: {
      ...(requestId ? { requestId } : {}),
      ...extraMeta,
    },
  });
}

export default sendSuccess;
