import { Router } from 'express';
import { asyncHandler } from '../lib/errors.js';
import { requireAuth } from '../lib/auth.js';
import { queryStats } from '../lib/stats.js';

const router = Router();

router.get('/', requireAuth, asyncHandler(async (req, res) => {
  const range = ['6h', '24h', '7d', '30d'].includes(String(req.query.range)) ? String(req.query.range) : '24h';
  const heatmapDays = [7, 30, 90].includes(Number(req.query.heatmapDays)) ? Number(req.query.heatmapDays) : 30;
  const scope = req.query.scope === 'all' || /^\d+$/.test(String(req.query.scope || '')) ? String(req.query.scope) : undefined;
  res.json(await queryStats(range, { heatmapDays, scope }));
}));

export default router;
