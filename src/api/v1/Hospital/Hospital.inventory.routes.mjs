import { Router } from 'express';
import Joi from 'joi';

import { requireAuth } from '../../../middleware/auth.middleware.mjs';
import { validate } from '../../../middleware/validate.middleware.mjs';
import { bedInventory, wardInventory } from './Hospital.controller.mjs';

const router = Router();
const id = Joi.string().uuid();
const pagination = {
  limit: Joi.number().integer().min(1).max(100).default(20),
  cursor: id.optional(),
};
const bedFilters = {
  ...pagination,
  status: Joi.string().valid(
    'ALL',
    'AVAILABLE',
    'OCCUPIED',
    'CLEANING',
    'MAINTENANCE',
    'OUT_OF_SERVICE'
  ),
  readiness: Joi.string().valid('READY', 'CLEANING', 'MAINTENANCE', 'OUT_OF_SERVICE'),
};

function noStore(_req, res, next) {
  res.setHeader('Cache-Control', 'no-store');
  next();
}

router.get(
  '/wards',
  noStore,
  requireAuth,
  validate({ query: Joi.object(pagination) }),
  wardInventory
);
router.get(
  '/wards/:wardId/beds',
  noStore,
  requireAuth,
  validate({ params: Joi.object({ wardId: id.required() }), query: Joi.object(bedFilters) }),
  bedInventory
);
router.get(
  '/beds/availability',
  noStore,
  requireAuth,
  validate({ query: Joi.object({ ...bedFilters, wardId: id.optional() }) }),
  bedInventory
);

export default router;
