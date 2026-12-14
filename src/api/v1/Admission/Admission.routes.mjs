import { Router } from 'express';
import Joi from 'joi';
import { requireAuth } from '../../../middleware/auth.middleware.mjs';
import { validate } from '../../../middleware/validate.middleware.mjs';
import { ApiError } from '../../../utils/ApiError.mjs';
import { sendSuccess } from '../../../utils/ApiResponse.mjs';
import { asyncHandler } from '../../../utils/asyncHandler.mjs';
import * as service from './Admission.service.mjs';
import * as lifecycle from './AdmissionLifecycle.service.mjs';

const router = Router();
const id = Joi.string().uuid().lowercase();
const limit = Joi.number().integer().min(1).max(100).default(20);
const admissionParams = Joi.object({ admissionId: id.required() });
const summaryParams = Joi.object({ summaryId: id.required() });
const patientParams = Joi.object({ patientId: id.required() });
const pagination = Joi.object({ cursor: id.optional(), limit });
const expectedVersion = Joi.number().integer().min(1).required();
const reason = Joi.string().trim().min(3).max(500).required();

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

function idempotencyKey(req) {
  const { error, value } = Joi.string()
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
  return value;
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
    const { hospitalId, admission, replayed } = await service.admitPatient({
      ...context(req),
      ...req.body,
      key: idempotencyKey(req),
    });
    return [replayed ? 200 : 201, { hospitalId, ...admission }];
  })
);

router.get(
  '/admissions/:admissionId',
  noStore,
  requireAuth,
  validate({ params: admissionParams }),
  endpoint(async (req) => {
    const getAdmission =
      req.auth.staffContext?.role === 'DOCTOR' ? lifecycle.doctorAdmission : service.getAdmission;
    return [200, await getAdmission({ ...context(req), ...req.params })];
  })
);

router.get(
  '/doctor/admissions',
  noStore,
  requireAuth,
  validate({ query: pagination }),
  endpoint(async (req) => [
    200,
    await lifecycle.doctorAdmissions({ ...context(req), ...req.query }),
  ])
);
router.get(
  '/patients/:patientId/visits',
  noStore,
  requireAuth,
  validate({ params: patientParams, query: pagination }),
  endpoint(async (req) => [
    200,
    await lifecycle.patientVisits({ ...context(req), ...req.params, ...req.query }),
  ])
);
router.get(
  '/admissions/:admissionId/bed-history',
  noStore,
  requireAuth,
  validate({ params: admissionParams, query: pagination }),
  endpoint(async (req) => [
    200,
    await lifecycle.bedHistory({ ...context(req), ...req.params, ...req.query }),
  ])
);

router.post(
  '/admissions/:admissionId/transfer',
  noStore,
  requireAuth,
  json,
  validate({
    params: admissionParams,
    body: Joi.object({
      targetWardId: id.required(),
      targetBedId: id.required(),
      reason,
      expectedVersion,
    }),
  }),
  endpoint(async (req) => [
    200,
    await lifecycle.transferBed({ ...context(req), ...req.params, ...req.body }),
  ])
);
router.post(
  '/admissions/:admissionId/discharge-summaries',
  noStore,
  requireAuth,
  json,
  validate({ params: admissionParams, body: Joi.object({ reason }) }),
  endpoint(async (req) => {
    const { replayed, ...draft } = await lifecycle.createSummary({
      ...context(req),
      ...req.params,
      ...req.body,
    });
    return [replayed ? 200 : 201, draft];
  })
);
router.patch(
  '/discharge-summaries/:summaryId',
  noStore,
  requireAuth,
  json,
  validate({
    params: summaryParams,
    body: Joi.object({
      expectedVersion,
      summaryText: Joi.string().trim().min(3).max(5000).required(),
      dischargeInstructions: Joi.string().trim().min(3).max(5000).required(),
      diagnosisSummary: Joi.string().trim().max(2000).allow(null, '').default(null),
      followUpInstructions: Joi.string().trim().max(2000).allow(null, '').default(null),
    }),
  }),
  endpoint(async (req) => [
    200,
    await lifecycle.updateSummary({ ...context(req), ...req.params, ...req.body }),
  ])
);
router.post(
  '/discharge-summaries/:summaryId/sign',
  noStore,
  requireAuth,
  json,
  validate({
    params: summaryParams,
    body: Joi.object({ expectedVersion, reviewed: Joi.boolean().strict().valid(true).required() }),
  }),
  endpoint(async (req) => [
    200,
    await lifecycle.signSummary({
      ...context(req),
      ...req.params,
      ...req.body,
      key: idempotencyKey(req),
    }),
  ])
);
router.post(
  '/admissions/:admissionId/discharge',
  noStore,
  requireAuth,
  json,
  validate({
    params: admissionParams,
    body: Joi.object({ expectedVersion, summaryId: id.required() }),
  }),
  endpoint(async (req) => [
    200,
    await lifecycle.discharge({
      ...context(req),
      ...req.params,
      ...req.body,
      key: idempotencyKey(req),
    }),
  ])
);
router.post(
  '/patients/:patientId/record-releases',
  noStore,
  requireAuth,
  json,
  validate({
    params: patientParams,
    body: Joi.object({
      sourceId: id.required(),
      sourceType: Joi.string().valid('DISCHARGE_SUMMARY').required(),
      audience: Joi.string().valid('PATIENT').required(),
      sourceVersion: expectedVersion,
      reason,
    }),
  }),
  endpoint(async (req) => {
    const { replayed, ...release } = await lifecycle.releaseSummary({
      ...context(req),
      ...req.params,
      ...req.body,
    });
    return [replayed ? 200 : 201, release];
  })
);
router.get(
  '/ward/beds/cleaning',
  noStore,
  requireAuth,
  validate({ query: pagination }),
  endpoint(async (req) => [200, await lifecycle.cleaningBeds({ ...context(req), ...req.query })])
);
router.post(
  '/beds/:bedId/readiness',
  noStore,
  requireAuth,
  json,
  validate({
    params: Joi.object({ bedId: id.required() }),
    body: Joi.object({ status: Joi.string().valid('READY').required(), expectedVersion, reason }),
  }),
  endpoint(async (req) => [
    200,
    await lifecycle.markReady({ ...context(req), ...req.params, ...req.body }),
  ])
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
