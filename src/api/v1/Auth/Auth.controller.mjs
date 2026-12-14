import { sendSuccess } from '../../../utils/ApiResponse.mjs';
import { asyncHandler } from '../../../utils/asyncHandler.mjs';
import {
  clearAuthCookies,
  parseCookies,
  setAuthCookiesAndHeader,
} from '../../../utils/cookie.utils.mjs';
import * as authService from './Auth.service.mjs';
import { limitPublicPortalAction } from '../PatientPortal/PortalBudget.mjs';

export const login = asyncHandler(async (req, res) => {
  const patient = req.body.contextType === 'PATIENT';
  if (patient) await limitPublicPortalAction(req.ip, 'PORTAL_LOGIN_ATTEMPT', 30);
  const data = await authService.login({
    email: req.body.email,
    password: req.body.password,
    hospitalId: req.body.hospitalId,
    contextType: req.body.contextType,
    userAgent: req.get('user-agent'),
    ip: req.ip,
    requestId: req.requestId,
  });
  setAuthCookiesAndHeader(res, {
    accessToken: data.accessToken,
    refreshToken: data.refreshToken,
    patient,
  });
  return sendSuccess(res, 200, patient ? { user: data.user, context: data.context } : data);
});

export const refresh = asyncHandler(async (req, res) => {
  const cookies = req.cookies ?? parseCookies(req.headers.cookie);
  const patient = req.body?.contextType === 'PATIENT';
  const refreshToken =
    req.body?.refreshToken || (patient ? cookies.patientRefreshToken : cookies.refreshToken);

  const data = await authService.refreshSession({
    refreshToken,
    hospitalId: req.body?.hospitalId,
    contextType: req.body?.contextType,
    requestId: req.requestId,
  });
  setAuthCookiesAndHeader(res, {
    accessToken: data.accessToken,
    refreshToken: data.refreshToken,
    patient,
  });
  return sendSuccess(res, 200, patient ? { refreshed: true } : data);
});

export const logout = asyncHandler(async (req, res) => {
  const cookies = req.cookies ?? parseCookies(req.headers.cookie);
  const refreshToken = req.body?.refreshToken || cookies.refreshToken;

  const data = await authService.logout({
    userId: req.auth.user.id,
    refreshToken,
    sessionId: req.auth.staffSessionId,
    requestId: req.requestId,
  });
  clearAuthCookies(res);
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
