import client from 'prom-client';
import { logger } from '../../config/logger';
import { AppError } from '../../utils/errors';
import type { DrafterInput, ListingDrafter } from './listing.drafter';
import {
  DRAFT_FIELDS,
  LOW_CONFIDENCE,
  rawDraftSchema,
  type DraftField,
  type DraftRequest,
  type ListingDraft,
  type RawDraft,
} from './listing.schemas';

export const BASE_CATEGORIES = ['tools', 'cameras', 'electronics', 'furniture', 'appliances', 'party', 'outdoor', 'sports', 'vehicles', 'clothing', 'other'];

// Plausibility ceilings in major units (rupees). Above these we treat the value as a parse error, not a price.
export const MAX_DAILY_RATE_MAJOR = 500_000;
export const MAX_DEPOSIT_MAJOR = 5_000_000;
// A value the transcript does not contain is capped here, so it always shows as "check this".
const UNGROUNDED_CONFIDENCE = 0.4;
const UNKNOWN_CATEGORY_CONFIDENCE = 0.4;

const draftTotal = new client.Counter({ name: 'listing_draft_total', help: 'AI listing drafts by outcome', labelNames: ['outcome'] });
const draftLatency = new client.Histogram({
  name: 'listing_draft_latency_seconds',
  help: 'AI listing draft latency',
  buckets: [0.5, 1, 2, 4, 8, 15, 30],
});
const draftMissing = new client.Counter({ name: 'listing_draft_missing_field_total', help: 'Fields the draft could not fill', labelNames: ['field'] });

// ---------------------------------------------------------------------------------------------
// Pure helpers (unit-tested without a database)
// ---------------------------------------------------------------------------------------------

const WORD_NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, fifteen: 15, twenty: 20,
};

/** Every number the speaker said, in major units: "₹5,000", "5k" and "1.5 lakh" all work; so do one..twenty. */
export function extractNumbers(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(k\b|thousand|lakhs?|lacs?)?/gi)) {
    const n = Number((m[1] ?? '').replace(/,/g, ''));
    if (Number.isNaN(n)) continue;
    const unit = (m[2] ?? '').toLowerCase();
    out.push(unit === 'k' || unit === 'thousand' ? n * 1000 : unit.startsWith('lakh') || unit.startsWith('lac') ? n * 100_000 : n);
  }
  for (const w of text.toLowerCase().match(/[a-z]+/g) ?? []) {
    const n = WORD_NUMBERS[w];
    if (n !== undefined) out.push(n);
  }
  return out;
}

export function majorToMinor(major: number | null): number | null {
  return major === null ? null : Math.round(major * 100);
}

/** Maps free text to a category the catalog already uses (case and plural insensitive). Unknown -> "other". */
export function normalizeCategory(raw: string | null, known: string[]): { value: string; exact: boolean } {
  const key = (raw ?? '').trim().toLowerCase();
  if (!key) return { value: 'other', exact: false };
  const singular = (s: string) => s.replace(/s$/, '');
  const hit = known.find((k) => k.toLowerCase() === key) ?? known.find((k) => singular(k.toLowerCase()) === singular(key));
  return hit ? { value: hit, exact: true } : { value: 'other', exact: false };
}

export interface SanitizeContext {
  transcript: string;
  categories: string[];
}

export interface Sanitized {
  draft: ListingDraft;
  confidence: Record<DraftField, number>;
  missingFields: DraftField[];
  lowConfidenceFields: DraftField[];
}

/**
 * The trust boundary. The model proposes, this decides.
 *  1. Photos cannot tell price, deposit or quantity: without a transcript those are forced to null,
 *     whatever the model returned.
 *  2. A number the transcript does not contain is kept but capped at low confidence ("check this").
 *  3. Implausible amounts are dropped.
 *  4. The server, not the model, computes missingFields and lowConfidenceFields.
 */
export function sanitizeDraft(raw: RawDraft, ctx: SanitizeContext): Sanitized {
  const hasTranscript = ctx.transcript.trim().length > 0;
  const spoken = hasTranscript ? extractNumbers(ctx.transcript) : [];
  const grounded = (n: number) => spoken.some((s) => Math.abs(s - n) < 0.005);
  const c = raw.confidence;

  const text = (v: string | null) => (v?.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim() || null);
  const title = text(raw.title);
  const description = text(raw.description);

  let category: string | null = null;
  let categoryConf = c.category ?? 0.5;
  if (raw.category) {
    const n = normalizeCategory(raw.category, ctx.categories);
    category = n.value;
    if (!n.exact) categoryConf = Math.min(categoryConf, UNKNOWN_CATEGORY_CONFIDENCE);
  }

  const numeric = (value: number | null, max: number, conf: number | undefined): { value: number | null; conf: number } => {
    if (value === null || !hasTranscript) return { value: null, conf: 0 };
    if (value > max) return { value: null, conf: 0 };
    return { value, conf: grounded(value) ? (conf ?? 0.5) : Math.min(conf ?? 0.5, UNGROUNDED_CONFIDENCE) };
  };
  const rate = numeric(raw.dailyRate, MAX_DAILY_RATE_MAJOR, c.dailyRate);
  const deposit = numeric(raw.securityDeposit, MAX_DEPOSIT_MAJOR, c.securityDeposit);
  const qty = numeric(raw.quantity, 10_000, c.quantity);

  const draft: ListingDraft = {
    title,
    description,
    category,
    dailyPriceMinor: majorToMinor(rate.value),
    depositMinor: majorToMinor(deposit.value),
    totalQty: qty.value,
  };
  const confidence: Record<DraftField, number> = {
    title: title ? (c.title ?? 0.5) : 0,
    description: description ? (c.description ?? 0.5) : 0,
    category: category ? categoryConf : 0,
    dailyPriceMinor: rate.conf,
    depositMinor: deposit.conf,
    totalQty: qty.conf,
  };
  const missingFields = DRAFT_FIELDS.filter((f) => draft[f] === null);
  const lowConfidenceFields = DRAFT_FIELDS.filter((f) => draft[f] !== null && confidence[f] < LOW_CONFIDENCE);
  return { draft, confidence, missingFields, lowConfidenceFields };
}

// ---------------------------------------------------------------------------------------------
// Orchestration (no database): call the drafter with a deadline, validate, sanitize
// ---------------------------------------------------------------------------------------------

export interface RunDraftOptions {
  drafter: ListingDrafter;
  categories: string[];
  timeoutMs: number;
}

export async function runDraft(req: DraftRequest, opts: RunDraftOptions): Promise<Sanitized & { latencyMs: number }> {
  const started = Date.now();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), opts.timeoutMs);
  const input: DrafterInput = { images: req.images, transcript: req.transcript, categories: opts.categories, signal: ac.signal };

  let raw: unknown;
  try {
    // Race the abort signal too, so a drafter that ignores `signal` still cannot hold the request open.
    raw = await Promise.race([
      opts.drafter.draft(input),
      new Promise<never>((_, reject) => ac.signal.addEventListener('abort', () => reject(new Error('aborted')))),
    ]);
  } catch (e) {
    if (ac.signal.aborted) {
      draftTotal.inc({ outcome: 'timeout' });
      throw new AppError(504, 'draft_timeout', 'The AI took too long. You can fill the form in manually.');
    }
    draftTotal.inc({ outcome: 'provider_error' });
    logger.warn({ err: e instanceof Error ? e.message : String(e) }, 'listing draft provider error');
    if (e instanceof AppError) throw new AppError(502, 'draft_unavailable', 'The AI is unavailable right now. You can fill the form in manually.');
    throw new AppError(502, 'draft_unavailable', 'The AI is unavailable right now. You can fill the form in manually.');
  } finally {
    clearTimeout(timer);
  }

  const parsed = rawDraftSchema.safeParse(raw);
  if (!parsed.success) {
    draftTotal.inc({ outcome: 'invalid_output' });
    logger.warn({ issues: parsed.error.issues.length }, 'listing draft failed schema validation');
    throw new AppError(502, 'draft_invalid_output', 'Could not read the AI result. You can fill the form in manually.');
  }

  const sanitized = sanitizeDraft(parsed.data, { transcript: req.transcript, categories: opts.categories });
  const latencyMs = Date.now() - started;
  draftTotal.inc({ outcome: 'ok' });
  draftLatency.observe(latencyMs / 1000);
  for (const f of sanitized.missingFields) draftMissing.inc({ field: f });
  return { ...sanitized, latencyMs };
}
