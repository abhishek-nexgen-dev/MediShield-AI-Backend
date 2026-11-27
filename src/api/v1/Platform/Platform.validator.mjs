import Joi from 'joi';
import {
  APPLICATION_DECISIONS,
  HOSPITAL_STATUSES,
  USER_MODERATION_ACTIONS,
} from './Platform.constant.mjs';

export const superAdminLoginSchema = {
  body: Joi.object({
    email: Joi.string()
      .trim()
      .lowercase()
      .email({ tlds: { allow: false } })
      .required(),
    password: Joi.string().min(1).required(),
  }),
};

export const paginationQuerySchema = {
  query: Joi.object({
    limit: Joi.number().integer().min(1).max(100).default(25),
    offset: Joi.number().integer().min(0).default(0),
    status: Joi.string().trim().optional(),
  }),
};

export const applicationIdParamSchema = {
  params: Joi.object({
    applicationId: Joi.string().uuid().required(),
  }),
};

export const reviewApplicationSchema = {
  params: Joi.object({
    applicationId: Joi.string().uuid().required(),
  }),
  body: Joi.object({
    decision: Joi.string()
      .valid(...APPLICATION_DECISIONS)
      .required(),
    reason: Joi.string().trim().min(3).max(1000).required(),
    expectedVersion: Joi.number().integer().min(1).required(),
  }),
};

export const acceptApplicationSchema = {
  params: Joi.object({
    applicationId: Joi.string().uuid().required(),
  }),
  body: Joi.object({
    reason: Joi.string().trim().min(3).max(1000).default('Application approved by Super Admin.'),
    expectedVersion: Joi.number().integer().min(1).optional(),
  }),
};

export const rejectApplicationSchema = {
  params: Joi.object({
    applicationId: Joi.string().uuid().required(),
  }),
  body: Joi.object({
    reason: Joi.string().trim().min(3).max(1000).required(),
    expectedVersion: Joi.number().integer().min(1).optional(),
  }),
};

export const hospitalIdParamSchema = {
  params: Joi.object({
    hospitalId: Joi.string().uuid().required(),
  }),
};

export const updateHospitalStatusSchema = {
  params: Joi.object({
    hospitalId: Joi.string().uuid().required(),
  }),
  body: Joi.object({
    status: Joi.string()
      .valid(...HOSPITAL_STATUSES)
      .required(),
    reason: Joi.string().trim().min(3).max(1000).required(),
    expectedVersion: Joi.number().integer().min(1).required(),
  }),
};

export const userIdParamSchema = {
  params: Joi.object({
    userId: Joi.string().uuid().required(),
  }),
};

export const moderateUserSchema = {
  params: Joi.object({
    userId: Joi.string().uuid().required(),
  }),
  body: Joi.object({
    action: Joi.string()
      .valid(...USER_MODERATION_ACTIONS)
      .required(),
    reason: Joi.string().trim().min(3).max(1000).required(),
    expectedVersion: Joi.number().integer().min(1).required(),
  }),
};

export const restoreUserSchema = {
  params: Joi.object({
    userId: Joi.string().uuid().required(),
  }),
  body: Joi.object({
    reason: Joi.string().trim().min(3).max(1000).required(),
    expectedVersion: Joi.number().integer().min(1).required(),
  }),
};
