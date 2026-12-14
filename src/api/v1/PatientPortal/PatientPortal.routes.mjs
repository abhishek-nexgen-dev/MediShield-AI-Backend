import { Router } from 'express';
import Joi from 'joi';

import DOTENV from '../../../constant/dotenv.constant.mjs';
import { requireAuth, requirePatientAuth } from '../../../middleware/auth.middleware.mjs';
import { validate } from '../../../middleware/validate.middleware.mjs';
import { ApiError } from '../../../utils/ApiError.mjs';
import { sendSuccess } from '../../../utils/ApiResponse.mjs';
import { asyncHandler } from '../../../utils/asyncHandler.mjs';
import { clearAuthCookies } from '../../../utils/cookie.utils.mjs';
import { logout } from '../Auth/Auth.service.mjs';
import { beginSignup, verifySignup } from './PortalAccounts.service.mjs';
import * as links from './PortalLinking.service.mjs';

const router = Router();
const id = Joi.string().uuid().lowercase();
const token = Joi.string()
  .trim()
  .pattern(/^[A-Za-z0-9_-]{43}$/)
  .messages({ 'string.pattern.base': 'Enter a valid portal code.' })
  .required();
const expectedVersion = Joi.number().integer().min(1).required();
const reason = Joi.string().trim().min(3).max(500).required();
const evidenceRef = Joi.string()
  .trim()
  .pattern(/^[A-Za-z0-9_-]{3,80}$/)
  .messages({
    'string.pattern.base':
      'Enter an evidence reference using letters, numbers, hyphens, or underscores.',
  })
  .required();
const confirmed = Joi.boolean().strict().valid(true).required();
const base = '/patient-portal';
const staff = '/patients/:patientId';
const patientParams = Joi.object({ patientId: id.required() });
const email = Joi.string()
  .trim()
  .lowercase()
  .max(254)
  .email({ tlds: { allow: false } });

function verifyRequest(req, res, next) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return next();
  const origin = req.get('origin');
  if (origin && !DOTENV.CORS_ALLOWED_ORIGINS.includes(origin))
    return next(
      new ApiError(403, 'UNTRUSTED_ORIGIN', 'This origin cannot submit portal requests.')
    );
  if (!req.is('application/json'))
    return next(new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send an application/json request.'));
  return next();
}

function endpoint(operation, successStatus = 200) {
  return asyncHandler(async (req, res) => {
    try {
      const { replayed, ...data } = await operation({
        ...(req.method === 'GET' ? { cursor: req.query.cursor, limit: req.query.limit } : req.body),
        ...req.params,
        auth: req.auth,
        patientAuth: req.patientAuth,
        expectedHospitalId: req.get('x-hospital-context'),
        requestId: req.get('x-request-id') ? undefined : req.requestId,
        ip: req.ip,
      });
      return sendSuccess(res, replayed ? 200 : successStatus, data);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(500, 'PORTAL_REQUEST_FAILED', 'Could not complete the portal request.');
    }
  });
}

router.post(
  base + '/accounts',
  verifyRequest,
  validate({
    body: Joi.object({
      email: Joi.string()
        .trim()
        .lowercase()
        .max(254)
        .email({ tlds: { allow: false } })
        .required(),
    }),
  }),
  endpoint(beginSignup, 202)
);
router.post(
  base + '/accounts/verify',
  verifyRequest,
  validate({
    body: Joi.object({
      token,
      password: Joi.string().min(12).max(128).required(),
      confirmPassword: Joi.string()
        .valid(Joi.ref('password'))
        .required()
        .messages({ 'any.only': 'Passwords must match.' }),
    }),
  }),
  endpoint(verifySignup)
);
router.post(
  base + '/logout',
  verifyRequest,
  requirePatientAuth,
  asyncHandler(async (req, res) => {
    const result = await logout({
      userId: req.patientAuth.id,
      sessionId: req.patientAuth.sessionId,
      requestId: req.requestId,
    });
    clearAuthCookies(res, true);
    return sendSuccess(res, 200, result);
  })
);
router.get(base + '/me', verifyRequest, requirePatientAuth, endpoint(links.portalMe));
router.get(
  base + '/links/:linkId',
  verifyRequest,
  requirePatientAuth,
  validate({ params: Joi.object({ linkId: id.required() }) }),
  endpoint(links.portalLink)
);
router.get(
  base + '/link-requests',
  verifyRequest,
  requirePatientAuth,
  validate({
    query: Joi.object({
      cursor: id.optional(),
      limit: Joi.number().integer().min(1).max(100).default(20),
    }),
  }),
  endpoint(links.portalRequests)
);
router.post(
  base + '/link-requests',
  verifyRequest,
  requirePatientAuth,
  validate({ body: Joi.object({ invitationToken: token }) }),
  endpoint(links.acceptInvitation, 201)
);

router.get(
  staff + '/portal-linking',
  verifyRequest,
  requireAuth,
  validate({ params: patientParams }),
  endpoint(links.reviewerState)
);
router.post(
  staff + '/portal-invitations',
  verifyRequest,
  requireAuth,
  validate({
    params: patientParams,
    body: Joi.object({
      expectedVersion,
      evidenceRef,
      verifiedEmail: email.optional(),
      identityConfirmed: confirmed,
      contactConfirmed: confirmed,
    }),
  }),
  endpoint(links.issueInvitation, 201)
);
router.post(
  staff + '/portal-link-requests/:linkRequestId/review',
  verifyRequest,
  requireAuth,
  validate({
    params: Joi.object({ patientId: id.required(), linkRequestId: id.required() }),
    body: Joi.object({
      decision: Joi.string().valid('APPROVE', 'REJECT').required(),
      expectedVersion,
      evidenceRef,
      reason,
      identityConfirmed: Joi.when('decision', {
        is: 'APPROVE',
        then: confirmed,
        otherwise: Joi.boolean().strict().optional(),
      }),
    }),
  }),
  endpoint(links.reviewRequest)
);
router.post(
  staff + '/portal-links/:linkId/revoke',
  verifyRequest,
  requireAuth,
  validate({
    params: Joi.object({ patientId: id.required(), linkId: id.required() }),
    body: Joi.object({ expectedVersion, reason }),
  }),
  endpoint(links.revokeLink)
);

export default router;
