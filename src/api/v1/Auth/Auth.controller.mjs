import { sendSuccess } from '../../../utils/ApiResponse.mjs';
import { asyncHandler } from '../../../utils/asyncHandler.mjs';
import * as authService from './Auth.service.mjs';

export const login = asyncHandler(async (req, res) => {
  const data = await authService.login({
    email: req.body.email,
    password: req.body.password,
    hospitalId: req.body.hospitalId,
    userAgent: req.get('user-agent'),
    ip: req.ip,
    requestId: req.requestId,
  });
  return sendSuccess(res, 200, data);
});

export const refresh = asyncHandler(async (req, res) => {
  const data = await authService.refreshSession({
    refreshToken: req.body.refreshToken,
    requestId: req.requestId,
  });
  return sendSuccess(res, 200, data);
});

export const logout = asyncHandler(async (req, res) => {
  const data = await authService.logout({
    userId: req.auth.user.id,
    refreshToken: req.body?.refreshToken,
    requestId: req.requestId,
  });
  return sendSuccess(res, 200, data);
});

export const me = asyncHandler(async (req, res) => {
  const data = await authService.getCurrentUser(req.auth);
  return sendSuccess(res, 200, data);
});

export const forgotPassword = asyncHandler(async (req, res) => {
  const data = await authService.forgotPassword({
    email: req.body.email,
    requestId: req.requestId,
  });
  return sendSuccess(res, 200, data);
});

export const resetPassword = asyncHandler(async (req, res) => {
  const data = await authService.resetPassword({
    token: req.body.token,
    newPassword: req.body.newPassword,
    requestId: req.requestId,
  });
  return sendSuccess(res, 200, data);
});
