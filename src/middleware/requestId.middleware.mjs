import { randomUUID } from 'node:crypto';

const REQUEST_ID_HEADER = 'x-request-id';

/**
 * Attach a unique request ID to each incoming request and echo it in `X-Request-Id`.
 *
 * @type {import('express').RequestHandler}
 */
export function requestIdMiddleware(req, res, next) {
  const incoming = req.get(REQUEST_ID_HEADER)?.trim();
  const requestId = incoming || `req_${randomUUID()}`;

  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);
  next();
}

export default requestIdMiddleware;
