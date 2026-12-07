import Joi from 'joi';

export const applyHospitalSchema = {
  body: Joi.object({
    legalName: Joi.string().trim().min(2).max(200).required(),
    displayName: Joi.string().trim().min(2).max(200).optional(),
    businessReference: Joi.string().trim().min(2).max(100).optional(),
    registrationAuthority: Joi.string().trim().min(2).max(150).optional(),

    contactName: Joi.string().trim().min(2).max(120).required(),
    contactEmail: Joi.string()
      .trim()
      .lowercase()
      .email({ tlds: { allow: false } })
      .required(),
    contactPhone: Joi.string()
      .trim()
      .pattern(/^\+[1-9]\d{6,14}$/)
      .optional()
      .messages({
        'string.pattern.base': 'contactPhone must be in E.164 format (e.g. +919876543210)',
      }),

    password: Joi.string().min(12).max(128).required(),
    confirmPassword: Joi.string().valid(Joi.ref('password')).required().messages({
      'any.only': 'confirmPassword must match password',
    }),

    addressLine1: Joi.string().trim().max(255).optional(),
    addressLine2: Joi.string().trim().max(255).optional(),
    city: Joi.string().trim().min(2).max(100).required(),
    state: Joi.string().trim().max(100).optional(),
    postalCode: Joi.string().trim().max(20).optional(),
    countryCode: Joi.string().trim().uppercase().length(2).default('IN'),
    timezone: Joi.string().trim().max(64).default('Asia/Kolkata'),
  }),
};

export const hospitalIdParamSchema = {
  params: Joi.object({
    hospitalId: Joi.string().uuid().required(),
  }),
};

export const listPublicHospitalsSchema = {
  query: Joi.object({
    limit: Joi.number().integer().min(1).max(100).default(25),
    offset: Joi.number().integer().min(0).default(0),
    status: Joi.string().trim().optional(),
  }),
};

export const updateHospitalProfileSchema = {
  params: Joi.object({
    hospitalId: Joi.string().uuid().required(),
  }),
  body: Joi.object({
    displayName: Joi.string().trim().min(2).max(200).optional(),
    contactEmail: Joi.string()
      .trim()
      .lowercase()
      .email({ tlds: { allow: false } })
      .optional(),
    contactPhone: Joi.string()
      .trim()
      .pattern(/^\+[1-9]\d{6,14}$/)
      .allow(null)
      .optional(),
    websiteUrl: Joi.string()
      .trim()
      .uri({ scheme: ['http', 'https'] })
      .allow(null, '')
      .optional(),
    addressLine1: Joi.string().trim().max(255).allow(null, '').optional(),
    addressLine2: Joi.string().trim().max(255).allow(null, '').optional(),
    city: Joi.string().trim().min(2).max(100).optional(),
    state: Joi.string().trim().max(100).allow(null, '').optional(),
    postalCode: Joi.string().trim().max(20).allow(null, '').optional(),
    timezone: Joi.string().trim().max(64).optional(),
    expectedVersion: Joi.number().integer().min(1).required(),
  })
    .min(2)
    .messages({
      'object.min': 'At least one profile field and expectedVersion are required.',
    }),
};

export const deleteHospitalSchema = {
  params: Joi.object({
    hospitalId: Joi.string().uuid().required(),
  }),
  body: Joi.object({
    reason: Joi.string().trim().min(3).max(1000).default('Archived by administrator.'),
    expectedVersion: Joi.number().integer().min(1).optional(),
  }),
};

export const deleteApplicationSchema = {
  params: Joi.object({
    applicationId: Joi.string().uuid().required(),
  }),
  body: Joi.object({
    expectedVersion: Joi.number().integer().min(1).optional(),
  }),
};
