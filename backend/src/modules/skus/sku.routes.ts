import { Router } from 'express';
import { z } from 'zod';
import { Types, type QueryFilter } from 'mongoose';
import { requireAuth, requireRole } from '../../middleware/auth';
import { validateBody } from '../../middleware/validate';
import { idempotency } from '../../middleware/idempotency';
import { recordDraftOutcome } from '../listings/listing.outcome';
import { AppError } from '../../utils/errors';
import { decodeCursor, encodeCursor } from '../../utils/pagination';
import { Sku, type SkuDoc } from './sku.model';
import { getAvailability } from '../availability/availability.service';

export const skuRouter = Router();

const createSchema = z.object({
  title: z.string().min(1).max(120),
  description: z.string().max(2000).default(''),
  category: z.string().min(1).max(40),
  images: z.array(z.string().url()).max(8).default([]),
  totalQty: z.number().int().min(1).max(10_000),
  bufferDays: z.number().int().min(0).max(14).default(0),
  dailyPriceMinor: z.number().int().min(0),
  depositMinor: z.number().int().min(0),
  currency: z.string().length(3).default('INR'),
  /** Set when the form was pre-filled by Quick List, so we can measure edits. Not stored on the Sku. */
  aiDraftId: z.string().regex(/^[a-f0-9]{24}$/).optional(),
});

const listQuerySchema = z.object({
  q: z.string().max(80).optional(),
  category: z.string().max(40).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().max(100).optional(),
});

// Idempotency-Key is required: a double tap or a retry on a bad connection must not publish twice.
skuRouter.post('/', requireAuth, requireRole('shop'), validateBody(createSchema), idempotency, async (req, res, next) => {
  try {
    const { aiDraftId, ...fields } = req.body as z.infer<typeof createSchema>;
    const sku = await Sku.create({ ...fields, shopId: req.auth!.userId });
    if (aiDraftId) {
      await recordDraftOutcome(aiDraftId, req.auth!.userId, sku._id, {
        title: sku.title,
        description: sku.description,
        category: sku.category,
        dailyPriceMinor: sku.dailyPriceMinor,
        depositMinor: sku.depositMinor,
        totalQty: sku.totalQty,
      });
    }
    res.status(201).json(sku);
  } catch (e) {
    next(e);
  }
});

// Cursor pagination on _id (newest first). Stable under inserts, unlike offset/skip.
skuRouter.get('/', async (req, res, next) => {
  try {
    const { q, category, limit, cursor } = listQuerySchema.parse(req.query);
    const filter: QueryFilter<SkuDoc> = { active: true };
    if (category) filter.category = category;
    if (q) filter.$text = { $search: q };
    const after = decodeCursor(cursor);
    if (after) filter._id = { $lt: after };

    const rows = await Sku.find(filter)
      .sort({ _id: -1 })
      .limit(limit + 1);
    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;
    const last = items[items.length - 1];
    res.json({ items, nextCursor: hasMore && last ? encodeCursor(last._id) : null });
  } catch (e) {
    next(e);
  }
});

skuRouter.get('/:id', async (req, res, next) => {
  try {
    const id = req.params['id'] ?? '';
    if (!Types.ObjectId.isValid(id)) throw new AppError(400, 'invalid_id', 'Invalid id');
    const sku = await Sku.findById(id);
    if (!sku) throw new AppError(404, 'not_found', 'SKU not found');
    res.json(sku);
  } catch (e) {
    next(e);
  }
});

skuRouter.get('/:id/availability', async (req, res, next) => {
  try {
    const q = z.object({ from: z.string(), to: z.string() }).parse(req.query);
    res.json({ days: await getAvailability(req.params['id'] ?? '', q.from, q.to) });
  } catch (e) {
    next(e);
  }
});
