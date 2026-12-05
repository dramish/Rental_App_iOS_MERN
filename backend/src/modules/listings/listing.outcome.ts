import { Types } from 'mongoose';
import { logger } from '../../config/logger';
import { DRAFT_FIELDS, type DraftField } from './listing.schemas';
import { ListingDraftEvent } from './listingDraftEvent.model';

type Values = Record<DraftField, string | number | null | undefined>;

/** Pure: which AI-filled fields did the shop change, and which empty ones did they fill by hand. */
export function diffDraft(draft: Partial<Values>, published: Partial<Values>): { edited: DraftField[]; filledManually: DraftField[] } {
  const edited: DraftField[] = [];
  const filledManually: DraftField[] = [];
  for (const f of DRAFT_FIELDS) {
    const proposed = draft[f] ?? null;
    const final = published[f] ?? null;
    if (proposed === null) {
      if (final !== null && final !== '') filledManually.push(f);
    } else if (proposed !== final) {
      edited.push(f);
    }
  }
  return { edited, filledManually };
}

/** Best effort: a failure here must never fail the publish. */
export async function recordDraftOutcome(draftId: string, userId: string, skuId: unknown, published: Partial<Values>): Promise<void> {
  try {
    const ev = await ListingDraftEvent.findOne({ _id: draftId, userId: new Types.ObjectId(userId), publishedSkuId: { $exists: false } });
    if (!ev) return;
    const { edited, filledManually } = diffDraft(ev.draft as Partial<Values>, published);
    const now = new Date();
    await ListingDraftEvent.updateOne(
      { _id: ev._id },
      {
        $set: {
          publishedSkuId: skuId,
          publishedAt: now,
          secondsToPublish: Math.round((now.getTime() - ev.createdAt.getTime()) / 1000),
          editedFields: edited,
          filledManuallyFields: filledManually,
        },
      },
    );
  } catch (err) {
    logger.warn({ err }, 'could not record listing draft outcome');
  }
}
