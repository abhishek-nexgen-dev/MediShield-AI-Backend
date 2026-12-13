import { Router } from 'express';
import DOTENV from '../../../constant/dotenv.constant.mjs';
import { requireAuth } from '../../../middleware/auth.middleware.mjs';
import { validate } from '../../../middleware/validate.middleware.mjs';
import { ApiError } from '../../../utils/ApiError.mjs';
import * as authController from './Auth.controller.mjs';
import {
  forgotPasswordSchema,
  loginSchema,
  logoutSchema,
  refreshSchema,
  resetPasswordSchema,
} from './Auth.validator.mjs';

const router = Router();

router.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  const origin = req.get('origin');
  if (req.method === 'POST' && origin && !DOTENV.CORS_ALLOWED_ORIGINS.includes(origin)) {
    return next(
      new ApiError(403, 'UNTRUSTED_ORIGIN', 'This origin cannot submit authentication requests.')
    );
  }
  return next();
});

router.post('/login', validate(loginSchema), authController.login);
router.post('/refresh', validate(refreshSchema), authController.refresh);
router.post('/password/forgot', validate(forgotPasswordSchema), authController.forgotPassword);
router.post('/password/reset', validate(resetPasswordSchema), authController.resetPassword);

router.post('/logout', requireAuth, validate(logoutSchema), authController.logout);
router.get('/me', requireAuth, authController.me);

export default router;
