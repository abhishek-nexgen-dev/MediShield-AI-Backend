import { Router } from 'express';
import { requireAuth } from '../../../middleware/auth.middleware.mjs';
import { getDashboard } from './Hospital.controller.mjs';

const router = Router();

router.get('/dashboard', requireAuth, getDashboard);

export default router;
