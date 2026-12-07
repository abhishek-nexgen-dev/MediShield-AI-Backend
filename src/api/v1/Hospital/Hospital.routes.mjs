import { Router } from 'express';
import { requireAuth, requirePlatformRole } from '../../../middleware/auth.middleware.mjs';
import { validate } from '../../../middleware/validate.middleware.mjs';
import * as hospitalController from './Hospital.controller.mjs';
import {
  applyHospitalSchema,
  deleteApplicationSchema,
  deleteHospitalSchema,
  hospitalIdParamSchema,
  listPublicHospitalsSchema,
  updateHospitalProfileSchema,
} from './Hospital.validator.mjs';

const router = Router();

// Public hospital endpoints (no auth required)
router.get('/', validate(listPublicHospitalsSchema), hospitalController.listPublic);
router.post('/apply', validate(applyHospitalSchema), hospitalController.apply);

router.delete(
  '/applications/:applicationId',
  requireAuth,
  requirePlatformRole('PLATFORM_ADMIN'),
  validate(deleteApplicationSchema),
  hospitalController.removeApplication
);

// Authenticated hospital profile management (HOSPITAL_ADMIN of hospital or PLATFORM_ADMIN)
router.get(
  '/:hospitalId',
  requireAuth,
  validate(hospitalIdParamSchema),
  hospitalController.getById
);
router.patch(
  '/:hospitalId',
  requireAuth,
  validate(updateHospitalProfileSchema),
  hospitalController.updateProfile
);
router.delete(
  '/:hospitalId',
  requireAuth,
  requirePlatformRole('PLATFORM_ADMIN'),
  validate(deleteHospitalSchema),
  hospitalController.remove
);

export default router;
