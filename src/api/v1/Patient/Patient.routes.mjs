import { Router } from 'express';
import { requireAuth } from '../../../middleware/auth.middleware.mjs';
import { validate } from '../../../middleware/validate.middleware.mjs';
import { ApiError } from '../../../utils/ApiError.mjs';
import { detail, lookup } from './Patient.controller.mjs';
import { detailSchema, lookupSchema } from './Patient.validator.mjs';

const router = Router();

router.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});

router.post(
  '/lookup',
  requireAuth,
  (req, _res, next) => {
    if (!req.is('application/json')) {
      return next(new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send the lookup as JSON.'));
    }
    return next();
  },
  validate(lookupSchema),
  lookup
);
router.get('/:patientId', requireAuth, validate(detailSchema), detail);

export default router;
