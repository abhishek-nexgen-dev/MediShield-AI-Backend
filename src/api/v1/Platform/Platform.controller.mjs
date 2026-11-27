import { sendSuccess } from '../../../utils/ApiResponse.mjs';
import { asyncHandler } from '../../../utils/asyncHandler.mjs';
import { setAuthCookiesAndHeader } from '../../../utils/cookie.utils.mjs';
import * as hospitalService from '../Hospital/Hospital.service.mjs';
import * as platformService from './Platform.service.mjs';

export const login = asyncHandler(async (req, res) => {
  const result = await platformService.loginSuperAdmin({
    email: req.body.email,
    password: req.body.password,
    requestId: req.requestId,
  });
  setAuthCookiesAndHeader(res, {
    accessToken: result.accessToken,
    refreshToken: result.refreshToken,
  });
  return sendSuccess(res, 200, result);
});

export const getDashboard = asyncHandler(async (_req, res) => {
  const data = await platformService.getPlatformDashboard();
  return sendSuccess(res, 200, data);
});

export const listApplications = asyncHandler(async (req, res) => {
  const data = await platformService.listHospitalApplications(req.query);
  return sendSuccess(res, 200, data);
});

export const getApplicationById = asyncHandler(async (req, res) => {
  const data = await platformService.getHospitalApplicationById(req.params.applicationId);
  return sendSuccess(res, 200, data);
});

export const reviewApplication = asyncHandler(async (req, res) => {
  const data = await platformService.reviewHospitalApplication({
    applicationId: req.params.applicationId,
    decision: req.body.decision,
    reason: req.body.reason,
    expectedVersion: req.body.expectedVersion,
    actorId: req.auth.user.id,
    requestId: req.requestId,
  });
  return sendSuccess(res, 200, data);
});

export const acceptApplication = asyncHandler(async (req, res) => {
  const data = await platformService.reviewHospitalApplication({
    applicationId: req.params.applicationId,
    decision: 'APPROVED',
    reason: req.body?.reason ?? 'Application approved by Super Admin.',
    expectedVersion: req.body?.expectedVersion,
    actorId: req.auth.user.id,
    requestId: req.requestId,
  });
  return sendSuccess(res, 200, data);
});

export const rejectApplication = asyncHandler(async (req, res) => {
  const data = await platformService.reviewHospitalApplication({
    applicationId: req.params.applicationId,
    decision: 'REJECTED',
    reason: req.body?.reason,
    expectedVersion: req.body?.expectedVersion,
    actorId: req.auth.user.id,
    requestId: req.requestId,
  });
  return sendSuccess(res, 200, data);
});

export const listHospitals = asyncHandler(async (req, res) => {
  const data = await platformService.listHospitals(req.query);
  return sendSuccess(res, 200, data);
});

export const getHospitalById = asyncHandler(async (req, res) => {
  const data = await platformService.getHospitalById(req.params.hospitalId);
  return sendSuccess(res, 200, data);
});

export const deleteHospitalById = asyncHandler(async (req, res) => {
  const data = await hospitalService.deleteHospital({
    hospitalId: req.params.hospitalId,
    reason: req.body?.reason ?? 'Archived by Super Admin.',
    expectedVersion: req.body?.expectedVersion,
    auth: req.auth,
    requestId: req.requestId,
  });
  return sendSuccess(res, 200, data);
});

export const updateHospitalStatus = asyncHandler(async (req, res) => {
  const data = await platformService.updateHospitalStatus({
    hospitalId: req.params.hospitalId,
    status: req.body.status,
    reason: req.body.reason,
    expectedVersion: req.body.expectedVersion,
    actorId: req.auth.user.id,
    requestId: req.requestId,
  });
  return sendSuccess(res, 200, data);
});

export const listUsers = asyncHandler(async (req, res) => {
  const data = await platformService.listUsers(req.query);
  return sendSuccess(res, 200, data);
});

export const moderateUser = asyncHandler(async (req, res) => {
  const data = await platformService.moderateUser({
    userId: req.params.userId,
    newStatus: req.body.action,
    reason: req.body.reason,
    expectedVersion: req.body.expectedVersion,
    actorId: req.auth.user.id,
    requestId: req.requestId,
  });
  return sendSuccess(res, 200, data);
});

export const restoreUser = asyncHandler(async (req, res) => {
  const data = await platformService.moderateUser({
    userId: req.params.userId,
    newStatus: 'ACTIVE',
    reason: req.body.reason,
    expectedVersion: req.body.expectedVersion,
    actorId: req.auth.user.id,
    requestId: req.requestId,
  });
  return sendSuccess(res, 200, data);
});

export const listAudit = asyncHandler(async (req, res) => {
  const data = await platformService.listAuditEvents(req.query);
  return sendSuccess(res, 200, data);
});
