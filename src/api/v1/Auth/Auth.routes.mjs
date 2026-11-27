import { Router } from 'express';
import { requireAuth } from '../../../middleware/auth.middleware.mjs';
import { validate } from '../../../middleware/validate.middleware.mjs';
import * as authController from './Auth.controller.mjs';
import {
  forgotPasswordSchema,
  loginSchema,
  logoutSchema,
  refreshSchema,
  resetPasswordSchema,
} from './Auth.validator.mjs';

const router = Router();

router.post('/login', validate(loginSchema), authController.login);
router.post('/refresh', validate(refreshSchema), authController.refresh);
router.post('/password/forgot', validate(forgotPasswordSchema), authController.forgotPassword);
router.post('/password/reset', validate(resetPasswordSchema), authController.resetPassword);

router.post('/logout', requireAuth, validate(logoutSchema), authController.logout);
router.get('/me', requireAuth, authController.me);

export default router;
