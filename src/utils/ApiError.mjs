/**
 * Standard application error aligned with the API error envelope.
 */
export class ApiError extends Error {
  /**
   * @param {number} statusCode
   * @param {string} code
   * @param {string} message
   * @param {{ details?: Record<string, unknown>, retryable?: boolean }} [options]
   */
  constructor(statusCode, code, message, options = {}) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = options.details ?? undefined;
    this.retryable = options.retryable ?? false;
    Error.captureStackTrace?.(this, this.constructor);
  }
}

export default ApiError;
