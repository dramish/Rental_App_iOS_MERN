import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { env } from '../../config/env';
import { requireAuth, requireRole } from '../../middleware/auth';
import { validateBody } from '../../middleware/validate';
import { services } from '../../services';
import { Sku } from '../skus/sku.model';
import { BASE_CATEGORIES, runDraft } from './listing.service';
import { draftRequestSchema, type DraftResponse } from './listing.schemas';
import { ListingDraftEvent } from './listingDraftEvent.model';

export const listingRouter = Router();

/** Drafts cost money and take seconds: cap them per shop user, not per IP. */
const draftLimiter = rateLimit({
  windowMs: 60_000,
  limit: env.LISTING_DRAFTS_PER_MINUTE,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.auth?.userId ?? 'anonymous',
  skip: () => env.NODE_ENV === 'test',
  message: { error: { code: 'draft_rate_limited', message: 'Too many AI drafts. Fill the form in manually for now.' } },
});

/**
 * Draft only. This never writes a Sku: the shop reviews the draft in the form and publishes with the
 * normal POST /v1/skus, so a bad AI answer can never put a wrong price live on its own.
 * Auth and the large-body parser for this path are mounted in app.ts, before the global 100kb parser.
 */
listingRouter.post('/draft', requireAuth, requireRole('shop'), draftLimiter, validateBody(draftRequestSchema), async (req, res, next) => {
  try {
    const body = draftRequestSchema.parse(req.body);
    const used = await Sku.distinct('category');
    const categories = [...new Set([...BASE_CATEGORIES, ...used.filter((c): c is string => typeof c === 'string')])].slice(0, 60);
    const drafter = services().listingDrafter;

    const result = await runDraft(body, { drafter, categories, timeoutMs: env.LISTING_AI_TIMEOUT_MS });

    const ev = await ListingDraftEvent.create({
      userId: req.auth!.userId,
      provider: drafter.name,
      usedImages: body.images.length,
      usedTranscript: body.transcript.length > 0,
      latencyMs: result.latencyMs,
      draft: result.draft,
      confidence: result.confidence,
      missingFields: result.missingFields,
      lowConfidenceFields: result.lowConfidenceFields,
    });

    const response: DraftResponse = {
      draftId: String(ev._id),
      draft: result.draft,
      confidence: result.confidence,
      missingFields: result.missingFields,
      lowConfidenceFields: result.lowConfidenceFields,
      source: { images: body.images.length, transcript: body.transcript.length > 0 },
      provider: drafter.name,
      latencyMs: result.latencyMs,
    };
    res.json(response);
  } catch (e) {
    next(e);
  }
});
