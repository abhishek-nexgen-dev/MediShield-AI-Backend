import { Router } from 'express';
import { getLiveness, getReadiness } from './Status.controller.mjs';

const router = Router();

router.get('/live', getLiveness);
router.get('/ready', getReadiness);

export default router;
