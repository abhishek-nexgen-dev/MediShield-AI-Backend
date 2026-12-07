import { Router } from 'express';
import { requireAuth, requirePlatformRole } from '../../../middleware/auth.middleware.mjs';
import { validate } from '../../../middleware/validate.middleware.mjs';
import { removeApplication } from '../Hospital/Hospital.controller.mjs';
import { deleteApplicationSchema, deleteHospitalSchema } from '../Hospital/Hospital.validator.mjs';
import { PLATFORM_ADMIN_ROLE } from './Platform.constant.mjs';
import * as platformController from './Platform.controller.mjs';
import {
  acceptApplicationSchema,
  applicationIdParamSchema,
  hospitalIdParamSchema,
  moderateUserSchema,
  paginationQuerySchema,
  rejectApplicationSchema,
  restoreUserSchema,
  reviewApplicationSchema,
  superAdminLoginSchema,
  updateHospitalStatusSchema,
} from './Platform.validator.mjs';

const router = Router();

// Public Super Admin login
router.post('/auth/login', validate(superAdminLoginSchema), platformController.login);

// All routes below require an authenticated sole PLATFORM_ADMIN
router.use(requireAuth, requirePlatformRole(PLATFORM_ADMIN_ROLE));

router.get('/dashboard', platformController.getDashboard);

router.get(
  '/hospital-applications',
  validate(paginationQuerySchema),
  platformController.listApplications
);
router.get(
  '/hospital-applications/:applicationId',
  validate(applicationIdParamSchema),
  platformController.getApplicationById
);
router.delete(
  '/hospital-applications/:applicationId',
  validate(deleteApplicationSchema),
  removeApplication
);
router.post(
  '/hospital-applications/:applicationId/review',
  validate(reviewApplicationSchema),
  platformController.reviewApplication
);
router.post(
  '/hospital-applications/:applicationId/accept',
  validate(acceptApplicationSchema),
  platformController.acceptApplication
);
router.post(
  '/hospital-applications/:applicationId/reject',
  validate(rejectApplicationSchema),
  platformController.rejectApplication
);

router.get('/hospitals', validate(paginationQuerySchema), platformController.listHospitals);
router.get(
  '/hospitals/:hospitalId',
  validate(hospitalIdParamSchema),
  platformController.getHospitalById
);
router.patch(
  '/hospitals/:hospitalId/status',
  validate(updateHospitalStatusSchema),
  platformController.updateHospitalStatus
);
router.delete(
  '/hospitals/:hospitalId',
  validate(deleteHospitalSchema),
  platformController.deleteHospitalById
);

router.get('/users', validate(paginationQuerySchema), platformController.listUsers);
router.post(
  '/users/:userId/moderation',
  validate(moderateUserSchema),
  platformController.moderateUser
);
router.post('/users/:userId/restore', validate(restoreUserSchema), platformController.restoreUser);

router.get('/audit', validate(paginationQuerySchema), platformController.listAudit);

export default router;
