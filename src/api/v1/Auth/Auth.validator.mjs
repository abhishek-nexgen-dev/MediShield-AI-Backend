import Joi from 'joi';

export const loginSchema = {
  body: Joi.object({
    email: Joi.string()
      .trim()
      .lowercase()
      .email({ tlds: { allow: false } })
      .required(),
    password: Joi.string().min(1).required(),
    hospitalId: Joi.string().uuid().optional(),
    contextType: Joi.string().valid('STAFF', 'PATIENT').optional(),
  }),
};

export const refreshSchema = {
  body: Joi.object({
    refreshToken: Joi.string().trim().min(10).optional(),
    hospitalId: Joi.string().uuid().optional(),
    contextType: Joi.string().valid('STAFF', 'PATIENT').optional(),
  }),
};

export const logoutSchema = {
  body: Joi.object({
    refreshToken: Joi.string().trim().min(10).optional(),
  }),
};

export const forgotPasswordSchema = {
  body: Joi.object({
    email: Joi.string()
      .trim()
      .lowercase()
      .email({ tlds: { allow: false } })
      .required(),
  }),
};

export const resetPasswordSchema = {
  body: Joi.object({
    token: Joi.string().trim().min(16).required(),
    newPassword: Joi.string().min(12).max(128).required(),
    confirmPassword: Joi.string().valid(Joi.ref('newPassword')).required().messages({
      'any.only': 'confirmPassword must match newPassword',
    }),
  }),
};
