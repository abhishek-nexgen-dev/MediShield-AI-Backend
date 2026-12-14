import { Router } from 'express';
import Joi from 'joi';
import { requireAuth } from '../../../middleware/auth.middleware.mjs';
import { validate } from '../../../middleware/validate.middleware.mjs';
import { ApiError } from '../../../utils/ApiError.mjs';
import { sendSuccess } from '../../../utils/ApiResponse.mjs';
import { asyncHandler } from '../../../utils/asyncHandler.mjs';
import * as service from './Admission.service.mjs';

const router = Router();
const id = Joi.string().uuid().lowercase();
const limit = Joi.number().integer().min(1).max(100).default(20);
const admissionParams = Joi.object({ admissionId: id.required() });

function noStore(_req, res, next) {
  res.setHeader('Cache-Control', 'no-store');
  next();
}

function json(req, _res, next) {
  if (!req.is('application/json'))
    return next(new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send an application/json request.'));
  return next();
}

function context(req) {
  return {
    auth: req.auth,
    expectedHospitalId: req.get('x-hospital-context'),
    requestId: req.get('x-request-id')?.trim() ? null : (req.requestId ?? null),
  };
}

function endpoint(operation) {
  return asyncHandler(async (req, res) => {
    try {
      const [status, result] = await operation(req);
      return sendSuccess(res, status, result);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(
        500,
        'ADMISSION_REQUEST_FAILED',
        'Could not complete the admission request.',
        { retryable: true }
      );
    }
  });
}

router.get(
  '/reception/queue',
  noStore,
  requireAuth,
  validate({ query: Joi.object({ patientId: id.optional(), limit }) }),
  endpoint(async (req) => [200, await service.listRequests({ ...context(req), ...req.query })])
);
router.post(
  '/reception/queue',
  noStore,
  requireAuth,
  json,
  validate({
    body: Joi.object({
      patientId: id.required(),
      wardId: id.required(),
      identityConfirmed: Joi.boolean().valid(true).required(),
    }),
  }),
  endpoint(async (req) => {
    const { hospitalId, request, replayed } = await service.requestAdmission({
      ...context(req),
      ...req.body,
    });
    return [replayed ? 200 : 201, { hospitalId, ...request }];
  })
);
router.post(
  '/reception/queue/:visitId/admission-decisions',
  noStore,
  requireAuth,
  json,
  validate({
    params: Joi.object({ visitId: id.required() }),
    body: Joi.object({
      wardId: id.required(),
      decision: Joi.string().valid('APPROVE_ADMISSION', 'REJECT_ADMISSION').required(),
      expectedVersion: Joi.number().integer().min(1).required(),
    }),
  }),
  endpoint(async (req) => [
    201,
    await service.decideAdmission({ ...context(req), ...req.params, ...req.body }),
  ])
);
router.get(
  '/admissions',
  noStore,
  requireAuth,
  validate({ query: Joi.object({ cursor: id.optional(), patientId: id.optional(), limit }) }),
  endpoint(async (req) => [200, await service.listAdmissions({ ...context(req), ...req.query })])
);
router.post(
  '/admissions',
  noStore,
  requireAuth,
  json,
  validate({
    body: Joi.object({
      patientId: id.required(),
      admissionDecisionId: id.required(),
      bedId: id.required(),
    }),
  }),
  endpoint(async (req) => {
    const { error, value: key } = Joi.string()
      .guid({ version: 'uuidv4', separator: '-' })
      .lowercase()
      .required()
      .validate(req.get('idempotency-key'));
    if (error)
      throw new ApiError(
        422,
        'IDEMPOTENCY_KEY_REQUIRED',
        'Send an Idempotency-Key header with a UUID v4.'
      );
    const { hospitalId, admission, replayed } = await service.admitPatient({
      ...context(req),
      ...req.body,
      key,
    });
    return [replayed ? 200 : 201, { hospitalId, ...admission }];
  })
);

router.get(
  '/admissions/:admissionId',
  noStore,
  requireAuth,
  validate({ params: admissionParams }),
  endpoint(async (req) => [200, await service.getAdmission({ ...context(req), ...req.params })])
);
router.post(
  '/admissions/:admissionId/wristbands',
  noStore,
  requireAuth,
  json,
  validate({
    params: admissionParams,
    body: Joi.object({
      replaceExisting: Joi.boolean().strict().default(false),
      expectedWristbandId: Joi.when('replaceExisting', {
        is: true,
        then: id.required(),
        otherwise: Joi.forbidden(),
      }),
    }),
  }),
  endpoint(async (req) => [
    201,
    await service.issueWristband({ ...context(req), ...req.params, ...req.body }),
  ])
);
router.post(
  '/admissions/:admissionId/wristbands/reprint',
  noStore,
  requireAuth,
  json,
  validate({
    params: admissionParams,
    body: Joi.object({ wristbandId: id.required() }),
  }),
  endpoint(async (req) => [
    200,
    await service.reprintWristband({ ...context(req), ...req.params, ...req.body }),
  ])
);
router.post(
  '/wristbands/resolve',
  noStore,
  requireAuth,
  json,
  validate({
    body: Joi.object({
      qrPayload: Joi.string()
        .pattern(/^ms:wristband:[A-Za-z0-9_-]{43}$/)
        .messages({ 'string.pattern.base': 'Enter a valid wristband code.' })
        .required(),
    }),
  }),
  endpoint(async (req) => [200, await service.resolveWristband({ ...context(req), ...req.body })])
);

export default router;
