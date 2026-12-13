import { sendSuccess } from '../../../utils/ApiResponse.mjs';
import { asyncHandler } from '../../../utils/asyncHandler.mjs';
import * as dashboardService from './Hospital.dashboard.service.mjs';
import * as inventoryService from './Hospital.inventory.service.mjs';
import * as hospitalService from './Hospital.service.mjs';

export const apply = asyncHandler(async (req, res) => {
  const data = await hospitalService.applyForHospital(req.body, req.requestId);
  return sendSuccess(res, 201, data);
});

export const listPublic = asyncHandler(async (req, res) => {
  const data = await hospitalService.listPublicHospitals(req.query);
  return sendSuccess(res, 200, data);
});

export const getById = asyncHandler(async (req, res) => {
  const data = await hospitalService.getHospitalById({
    hospitalId: req.params.hospitalId,
    auth: req.auth,
  });
  return sendSuccess(res, 200, data);
});

export const getDashboard = asyncHandler(async (req, res) => {
  const data = await dashboardService.getDashboard(req.auth.staffContext);
  res.setHeader('Cache-Control', 'no-store');
  return sendSuccess(res, 200, data);
});

export const wardInventory = asyncHandler(async (req, res) => {
  const data = await inventoryService.listWards({
    staff: req.auth.staffContext,
    expectedHospitalId: req.get('x-hospital-context'),
    limit: req.query.limit,
    cursor: req.query.cursor,
  });
  return sendSuccess(res, 200, data);
});

export const bedInventory = asyncHandler(async (req, res) => {
  const data = await inventoryService.listBeds({
    staff: req.auth.staffContext,
    expectedHospitalId: req.get('x-hospital-context'),
    wardId: req.params.wardId ?? req.query.wardId,
    status: req.query.status ?? (req.params.wardId || req.query.readiness ? 'ALL' : 'AVAILABLE'),
    readiness: req.query.readiness,
    limit: req.query.limit,
    cursor: req.query.cursor,
  });
  return sendSuccess(res, 200, data);
});

export const updateProfile = asyncHandler(async (req, res) => {
  const data = await hospitalService.updateHospitalProfile({
    hospitalId: req.params.hospitalId,
    payload: req.body,
    auth: req.auth,
    requestId: req.requestId,
  });
  return sendSuccess(res, 200, data);
});

export const remove = asyncHandler(async (req, res) => {
  const data = await hospitalService.deleteHospital({
    hospitalId: req.params.hospitalId,
    reason: req.body?.reason ?? 'Archived by administrator.',
    expectedVersion: req.body?.expectedVersion,
    auth: req.auth,
    requestId: req.requestId,
  });
  return sendSuccess(res, 200, data);
});

export const removeApplication = asyncHandler(async (req, res) => {
  const data = await hospitalService.deleteHospitalApplication({
    applicationId: req.params.applicationId,
    expectedVersion: req.body.expectedVersion,
    actorId: req.auth.user.id,
    requestId: req.requestId,
  });
  return sendSuccess(res, 200, data);
});
