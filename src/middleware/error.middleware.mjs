import DOTENV from '../constant/dotenv.constant.mjs';
import { ApiError } from '../utils/ApiError.mjs';

/**
 * Handle unmatched routes with a 404 ApiError.
 *
 * @type {import('express').RequestHandler}
 */
export function notFoundHandler(req, _res, next) {
  next(new ApiError(404, 'ROUTE_NOT_FOUND', `Route ${req.method} ${req.originalUrl} not found.`));
}

/**
 * Global Express error-handling middleware returning the standard error envelope.
 *
 * @type {import('express').ErrorRequestHandler}
 */
export function errorHandler(err, req, res, _next) {
  const isApiError = err instanceof ApiError;
  const statusCode = isApiError ? err.statusCode : err.statusCode || err.status || 500;
  const code = isApiError ? err.code : statusCode >= 500 ? 'INTERNAL_ERROR' : 'REQUEST_ERROR';
  const message =
    statusCode >= 500 && DOTENV.IS_PRODUCTION
      ? 'An unexpected internal error occurred.'
      : err.message || 'An unexpected error occurred.';

  if (statusCode >= 500) {
    console.error(`[error] [${req.requestId ?? '-'}]`, err);
  }

  return res.status(statusCode).json({
    error: {
      code,
      message,
      ...(isApiError && err.details !== undefined ? { details: err.details } : {}),
      retryable: isApiError ? err.retryable : statusCode >= 500,
    },
    meta: {
      ...(req.requestId ? { requestId: req.requestId } : {}),
    },
  });
}
