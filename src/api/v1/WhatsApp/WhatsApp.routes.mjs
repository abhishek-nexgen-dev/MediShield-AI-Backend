import { Router } from 'express';
import Joi from 'joi';
import { requireAuth } from '../../../middleware/auth.middleware.mjs';
import { validate } from '../../../middleware/validate.middleware.mjs';
import { ApiError } from '../../../utils/ApiError.mjs';
import { sendSuccess } from '../../../utils/ApiResponse.mjs';
import { asyncHandler } from '../../../utils/asyncHandler.mjs';
import * as service from './WhatsApp.service.mjs';

const router = Router({ mergeParams: true });
const id = Joi.string().uuid().lowercase().required();
const patientParams = Joi.object({ patientId: id });
const idempotencyKey = Joi.string()
  .guid({ version: 'uuidv4', separator: '-' })
  .lowercase()
  .required();

router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
router.use(requireAuth);

function json(req, _res, next) {
  if (!req.is('application/json'))
    return next(new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send an application/json request.'));
  return next();
}

function endpoint(operation) {
  return asyncHandler(async (req, res) => {
    try {
      const [status, data] = await operation(req, {
        auth: req.auth,
        hospitalHeader: req.get('x-hospital-context'),
        patientId: req.params.patientId,
      });
      return sendSuccess(res, status, data);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(
        500,
        'WHATSAPP_REQUEST_FAILED',
        'Could not complete the WhatsApp request.',
        { retryable: true }
      );
    }
  });
}

router.get(
  '/',
  validate({ params: patientParams }),
  endpoint(async (_req, context) => [200, await service.getWhatsApp(context)])
);
router.put(
  '/consent',
  json,
  validate({
    params: patientParams,
    body: Joi.object({ granted: Joi.boolean().strict().required() }),
  }),
  endpoint(async (req, context) => [200, await service.setConsent(context, req.body.granted)])
);

router.post(
  '/messages',
  json,
  validate({
    params: patientParams,
    body: Joi.object({
      kind: Joi.string().valid('NOTIFICATION', 'REMINDER').required(),
      scheduledAt: Joi.when('kind', {
        is: 'REMINDER',
        then: Joi.string()
          .strict()
          .isoDate()
          .pattern(/T.+(?:Z|[+-]\d\d:\d\d)$/)
          .required(),
        otherwise: Joi.forbidden(),
      }),
    }),
  }),
  endpoint(async (req, context) => {
    const { error, value } = idempotencyKey.validate(req.get('idempotency-key'));
    if (error)
      throw new ApiError(
        422,
        'IDEMPOTENCY_KEY_REQUIRED',
        'Send an Idempotency-Key header with a UUID v4.'
      );
    const result = await service.queueMessage(context, {
      kind: req.body.kind,
      scheduledAt: req.body.scheduledAt ? new Date(req.body.scheduledAt).toISOString() : undefined,
      idempotencyKey: value,
    });
    return [
      result.replayed ? 200 : 202,
      { hospitalId: result.hospitalId, message: result.message },
    ];
  })
);

router.delete(
  '/messages/:messageId',
  validate({ params: patientParams.keys({ messageId: id }) }),
  endpoint(async (req, context) => [
    200,
    await service.cancelMessage(context, req.params.messageId),
  ])
);

export default router;
