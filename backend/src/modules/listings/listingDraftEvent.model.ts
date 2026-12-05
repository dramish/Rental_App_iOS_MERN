import { Schema, model, Types } from 'mongoose';

/**
 * One row per AI draft: what we proposed, and (once the shop publishes) what they actually published.
 * This is the product-metrics table: edit rate per field, fill rate, time to publish.
 * It stores the sanitized draft only. The transcript, audio and photos are never persisted.
 */
const schema = new Schema({
  userId: { type: Types.ObjectId, ref: 'User', required: true, index: true },
  provider: { type: String, required: true },
  usedImages: { type: Number, required: true },
  usedTranscript: { type: Boolean, required: true },
  latencyMs: { type: Number, required: true },
  draft: { type: Schema.Types.Mixed, required: true },
  confidence: { type: Schema.Types.Mixed, required: true },
  missingFields: { type: [String], default: [] },
  lowConfidenceFields: { type: [String], default: [] },
  createdAt: { type: Date, default: Date.now },
  // Filled in when the draft is published (POST /v1/skus with aiDraftId).
  publishedSkuId: { type: Types.ObjectId, ref: 'Sku' },
  publishedAt: { type: Date },
  secondsToPublish: { type: Number },
  /** AI-filled fields the shop changed before publishing. */
  editedFields: { type: [String], default: [] },
  /** Fields the AI left empty that the shop filled in by hand. */
  filledManuallyFields: { type: [String], default: [] },
});
schema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 24 * 3600 }); // keep 90 days

export const ListingDraftEvent = model('ListingDraftEvent', schema);
