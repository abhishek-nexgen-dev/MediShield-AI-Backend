import { Router } from 'express';
import { requireAuth } from '../../../middleware/auth.middleware.mjs';
import { validate } from '../../../middleware/validate.middleware.mjs';
import { ApiError } from '../../../utils/ApiError.mjs';
import { create, detail, lookup } from './Patient.controller.mjs';
import {
  createSchema,
  detailSchema,
  lookupSchema,
  validateRegistrationKey,
} from './Patient.validator.mjs';

const router = Router();

router.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});

function requireJson(req, _res, next) {
  if (!req.is('application/json')) {
    return next(new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send an application/json request.'));
  }
  return next();
}

router.post('/lookup', requireAuth, requireJson, validate(lookupSchema), lookup);
router.post('/', requireAuth, requireJson, validateRegistrationKey, validate(createSchema), create);
router.get('/:patientId', requireAuth, validate(detailSchema), detail);

export default router;
