import { z } from 'zod';

/** Fields of a Sku that Quick List can fill. Order is the order the form shows them. */
export const DRAFT_FIELDS = ['title', 'description', 'category', 'dailyPriceMinor', 'depositMinor', 'totalQty'] as const;
export type DraftField = (typeof DRAFT_FIELDS)[number];

/** Fields where a wrong value costs real money (the deposit is authorized on a card). */
export const MONEY_FIELDS: readonly DraftField[] = ['dailyPriceMinor', 'depositMinor'];

/** Below this a field is shown as "check this" instead of as a clean AI fill. */
export const LOW_CONFIDENCE = 0.6;

export const MAX_IMAGES = 5;
/** Per image, base64 characters. The iOS client downsamples to ~1280px JPEG (about 150-400 KB). */
export const MAX_IMAGE_BASE64_CHARS = 3_000_000;
/** Body limit for the draft route only. The global JSON limit stays 100kb. */
export const DRAFT_BODY_LIMIT = '8mb';

export const draftRequestSchema = z
  .object({
    images: z
      .array(
        z.object({
          mediaType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
          data: z.string().min(1).max(MAX_IMAGE_BASE64_CHARS), // base64, no data: prefix
        }),
      )
      .max(MAX_IMAGES)
      .default([]),
    transcript: z.string().trim().max(2000).default(''),
  })
  .refine((v) => v.images.length > 0 || v.transcript.length > 0, {
    message: 'Provide at least one photo or a spoken/typed description',
    path: ['images'],
  });
export type DraftRequest = z.infer<typeof draftRequestSchema>;

const conf = z.number().min(0).max(1);

/**
 * What the model must return. Prices are in major units (rupees) because models are far better at
 * "800" than at "80000 paise"; the server converts to integer minor units. Everything is nullable:
 * null means "not stated / cannot tell". The model never decides what is missing, the server does.
 */
export const rawDraftSchema = z.object({
  title: z.string().max(120).nullable(),
  description: z.string().max(2000).nullable(),
  category: z.string().max(40).nullable(),
  dailyRate: z.number().nonnegative().nullable(),
  securityDeposit: z.number().nonnegative().nullable(),
  quantity: z.number().int().min(1).nullable(),
  confidence: z
    .object({
      title: conf,
      description: conf,
      category: conf,
      dailyRate: conf,
      securityDeposit: conf,
      quantity: conf,
    })
    .partial(),
});
export type RawDraft = z.infer<typeof rawDraftSchema>;

export interface ListingDraft {
  title: string | null;
  description: string | null;
  category: string | null;
  dailyPriceMinor: number | null;
  depositMinor: number | null;
  totalQty: number | null;
}

export interface DraftResponse {
  draftId: string;
  draft: ListingDraft;
  /** 0 for a field that is missing. */
  confidence: Record<DraftField, number>;
  missingFields: DraftField[];
  lowConfidenceFields: DraftField[];
  source: { images: number; transcript: boolean };
  provider: string;
  latencyMs: number;
}
