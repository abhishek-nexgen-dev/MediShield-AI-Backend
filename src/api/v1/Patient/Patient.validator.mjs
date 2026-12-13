import Joi from 'joi';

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
