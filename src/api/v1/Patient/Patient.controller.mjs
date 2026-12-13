import { ApiError } from '../../../utils/ApiError.mjs';
import { asyncHandler } from '../../../utils/asyncHandler.mjs';
import { sendSuccess } from '../../../utils/ApiResponse.mjs';
import * as service from './Patient.service.mjs';

function auditRequestId(req) {
  return req.get('x-request-id')?.trim() ? undefined : req.requestId;
}

export const lookup = asyncHandler(async (req, res) => {
  const data = await service.lookupPatient({
    auth: req.auth,
    expectedHospitalId: req.get('x-hospital-context'),
    identifierType: req.body.identifierType,
    identifier: req.body.identifier,
    requestId: auditRequestId(req),
  });
  return sendSuccess(res, 200, data);
});

export const detail = asyncHandler(async (req, res) => {
  const data = await service.getPatient({
    auth: req.auth,
    expectedHospitalId: req.get('x-hospital-context'),
    patientId: req.params.patientId,
    requestId: auditRequestId(req),
  });
  return sendSuccess(res, 200, data);
});

export const create = asyncHandler(async (req, res) => {
  const result = await service
    .createPatient({
      auth: req.auth,
      expectedHospitalId: req.get('x-hospital-context'),
      idempotencyKey: req.registrationKey,
      profile: req.body,
      requestId: auditRequestId(req),
    })
    .catch((error) => {
      if (error instanceof ApiError) throw error;
      // PostgreSQL error details can contain the submitted demographics.
      throw new ApiError(500, 'PATIENT_REGISTRATION_FAILED', 'Could not save the patient.', {
        retryable: true,
      });
    });
  return sendSuccess(res, result.replayed ? 200 : 201, result.patient);
});
