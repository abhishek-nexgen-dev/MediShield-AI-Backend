import { checkDbHealth } from '../../../config/db.config.mjs';
import { sendSuccess } from '../../../utils/ApiResponse.mjs';
import { asyncHandler } from '../../../utils/asyncHandler.mjs';

/**
 * Liveness probe: confirms the HTTP process is running.
 */
export const getLiveness = (_req, res) => {
  return sendSuccess(res, 200, {
    status: 'ok',
    uptimeSeconds: Math.floor(process.uptime()),
  });
};

/**
 * Readiness probe: confirms PostgreSQL connectivity.
 */
export const getReadiness = asyncHandler(async (req, res) => {
  const db = await checkDbHealth();

  if (db.status !== 'up') {
    return res.status(503).json({
      error: {
        code: 'DEPENDENCY_UNAVAILABLE',
        message: 'Database readiness check failed.',
        details: { db },
        retryable: true,
      },
      meta: {
        ...(req.requestId ? { requestId: req.requestId } : {}),
      },
    });
  }

  return sendSuccess(res, 200, {
    status: 'ready',
    checks: { db },
  });
});
