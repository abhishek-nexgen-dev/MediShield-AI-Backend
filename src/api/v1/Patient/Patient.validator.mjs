import Joi from 'joi';
import { ApiError } from '../../../utils/ApiError.mjs';

const patientId = Joi.string()
  .pattern(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i)
  .messages({ 'string.pattern.base': 'Enter a valid hospital patient ID.' })
  .required();

export const lookupSchema = {
  body: Joi.object({
    identifierType: Joi.string().valid('PATIENT_ID', 'MRN').required(),
    identifier: Joi.when('identifierType', {
      is: 'PATIENT_ID',
      then: patientId.trim(),
      otherwise: Joi.string()
        .trim()
        .max(128)
        .pattern(/^[^\p{Cc}]+$/u)
        .messages({ 'string.pattern.base': 'Enter a valid medical record number.' })
        .required(),
    }),
  }),
};

export const detailSchema = {
  params: Joi.object({ patientId }),
};

const name = Joi.string()
  .trim()
  .max(100)
  .pattern(/^[^\p{Cc}]+$/u)
  .messages({ 'string.pattern.base': 'Enter a valid name.' });

const dateOfBirth = Joi.string()
  .pattern(/^\d{4}-\d{2}-\d{2}$/)
  .custom((value, helpers) => {
    const date = new Date(value);
    if (
      value.startsWith('0000') ||
      !Number.isFinite(date.getTime()) ||
      date.toISOString().slice(0, 10) !== value ||
      date > new Date()
    )
      return helpers.error('any.invalid');
    return value;
  })
  .messages({
    'any.invalid': 'Enter a calendar date on or before today.',
    'string.pattern.base': 'Use YYYY-MM-DD for date of birth.',
  });

export const createSchema = {
  body: Joi.object({
    givenName: name.required(),
    familyName: name.optional(),
    dateOfBirth: dateOfBirth.optional(),
    birthDateEstimated: Joi.when('dateOfBirth', {
      is: Joi.exist(),
      then: Joi.boolean().default(false),
      otherwise: Joi.valid(false).default(false),
    }),
    sexAtBirth: Joi.string().valid('FEMALE', 'MALE', 'INTERSEX', 'UNSPECIFIED').optional(),
    phone: Joi.string()
      .trim()
      .pattern(/^\+[1-9]\d{1,14}$/)
      .messages({
        'string.pattern.base': 'Enter an international phone number such as +12025550100.',
      })
      .optional(),
    email: Joi.string()
      .trim()
      .lowercase()
      .max(254)
      .email({ tlds: { allow: false } })
      .optional(),
  }),
};

const registrationKey = Joi.string()
  .pattern(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i)
  .required();

export function validateRegistrationKey(req, _res, next) {
  const { error, value } = registrationKey.validate(req.get('idempotency-key'));
  if (error)
    return next(
      new ApiError(
        422,
        'IDEMPOTENCY_KEY_REQUIRED',
        'Send an Idempotency-Key header with a UUID v4.'
      )
    );
  req.registrationKey = value.toLowerCase();
  return next();
}
