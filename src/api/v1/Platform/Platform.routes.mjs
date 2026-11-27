import { Router } from 'express';
import { requireAuth, requirePlatformRole } from '../../../middleware/auth.middleware.mjs';
import { validate } from '../../../middleware/validate.middleware.mjs';
import { PLATFORM_ADMIN_ROLE } from './Platform.constant.mjs';
import * as platformController from './Platform.controller.mjs';
import {
  moderateUserSchema,
  paginationQuerySchema,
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
router.post(
  '/hospital-applications/:applicationId/review',
  validate(reviewApplicationSchema),
  platformController.reviewApplication
);

router.get('/hospitals', validate(paginationQuerySchema), platformController.listHospitals);
router.patch(
  '/hospitals/:hospitalId/status',
  validate(updateHospitalStatusSchema),
  platformController.updateHospitalStatus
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
