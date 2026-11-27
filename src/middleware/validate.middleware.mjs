import { ApiError } from '../utils/ApiError.mjs';

/**
 * Validate `req.body`, `req.query`, and/or `req.params` using Joi schemas.
 *
 * @param {{ body?: import('joi').Schema, query?: import('joi').Schema, params?: import('joi').Schema }} schemas
 * @returns {import('express').RequestHandler}
 */
export function validate(schemas) {
  return (req, _res, next) => {
    const details = {};

    for (const key of ['params', 'query', 'body']) {
      const schema = schemas[key];
      if (!schema) continue;

      const target = key === 'body' ? (req.body ?? {}) : req[key];
      const { error, value } = schema.validate(target, {
        abortEarly: false,
        stripUnknown: true,
        convert: true,
      });

      if (error) {
        details[key] = error.details.map((d) => ({
          path: d.path.join('.'),
          message: d.message,
        }));
      } else if (key === 'query') {
        Object.defineProperty(req, 'query', {
          value,
          configurable: true,
          enumerable: true,
          writable: true,
        });
      } else {
        req[key] = value;
      }
    }

    if (Object.keys(details).length > 0) {
      return next(
        new ApiError(422, 'VALIDATION_ERROR', 'Request validation failed.', {
          details,
        })
      );
    }

    return next();
  };
}

export default validate;
