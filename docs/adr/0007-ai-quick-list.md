# ADR 0007: AI Quick List (photo + voice to a listing draft)

- Status: accepted
- Date: 2026-12-04

## Context
A listing is six fields typed on a phone, and a shop lists dozens of items. That is the biggest friction in supply onboarding. We want the shop to photograph the item and say what it is, and get a pre-filled form. The risk is specific: the deposit is authorized on a customer's card, so a wrong AI-filled price or deposit that goes live is a money bug, not a typo.

## Options considered
1. **Auto-publish from the AI.** Fastest, but a hallucinated price goes live with no human in the loop. Rejected.
2. **Photo only.** A photo can name the item but cannot know price, deposit or quantity. Half-empty form.
3. **Voice only.** Gets the money and quantity but not what the item is when the shop does not say it, and is a weaker demo of multimodal.
4. **Photo + voice, draft only, shop confirms.** Chosen.

Transcription: Apple Speech on the device (no per-minute bill, audio stays on the phone on supported devices) vs a server-side speech model (better accuracy on noisy shops and code-switching, costs money and sends audio off the device). Chose on-device first; the draft endpoint takes text, so swapping the transcriber later changes nothing on the server.

## Decision
- `POST /v1/listings/draft` (shop role only) takes up to 5 downsampled photos and a transcript, and returns a **draft**. It never writes a Sku.
- Publish is the existing `POST /v1/skus`, now with a required `Idempotency-Key`, so a double tap cannot publish twice.
- Providers sit behind `ListingDrafter` (`fake`, `gemini`, `anthropic`, `groq`, and a generic `openai-compatible` one for Mistral, OpenRouter, Cerebras, Ollama and OpenAI). Groq uses one multimodal model, Qwen 3.8 27B, for notes and photos (Groq retired Llama 3.3 70B and Llama 4 Scout in 2026); `LISTING_AI_VISION_MODEL` can name a different model for requests with photos. Anthropic is forced to answer through a tool whose JSON schema is generated from the Zod schema; Gemini uses JSON mode with the shape in the prompt. Both are then validated by the same Zod schema. Everything is nullable: null means "not stated".
- **The server is the trust boundary**, not the model (`sanitizeDraft`):
  1. No transcript means price, deposit and quantity are forced to null, whatever the model returned. A photo cannot tell price.
  2. A number the speaker never said is kept but capped at low confidence, so it shows as "check this".
  3. Implausible amounts are dropped. Prices are converted from rupees to integer minor units on the server.
  4. `missingFields` and `lowConfidenceFields` are computed by the server, never taken from the model.
- **The form enforces the rest** (`ListingForm`): AI never overwrites what the shop typed; AI-filled price and deposit must be confirmed (edit or "Looks right") before Publish enables.
- **Fallback:** a 20s server deadline (raced against the abort signal, so a provider that ignores it cannot hold the request), a short client timeout, and any failure (timeout, 429, offline, bad model output) leaves the manual form untouched with a notice.
- **Cost controls:** per-user rate limit (default 10 drafts/min), 8 MB body limit on this route only (auth runs before the big parser), photos downsampled to ~1280px on device.
- Prompt-injection stance: transcript and text in photos are data; the worst a malicious note can do is change the draft, which the server sanitizes and the shop reviews.

## Measuring it
Every draft writes a `ListingDraftEvent`: sanitized draft, confidence, latency, provider. On publish, `aiDraftId` links the final Sku back so we store which AI fields were **edited** and which empty fields the shop **filled by hand**, plus seconds to publish. The transcript, audio and photos are never stored.

- Success: time to publish (with vs without Quick List), share of listings created with Quick List, fill rate per field.
- Quality: edit rate per field, money-confirm rate, low-confidence rate.
- Guardrails: false-fill rate on money/quantity (target 0 on the golden set), fallback rate, p95 latency, cost per draft.

```js
db.listingdraftevents.aggregate([
  { $match: { publishedAt: { $exists: true } } },
  { $unwind: { path: "$editedFields", preserveNullAndEmptyArrays: true } },
  { $group: { _id: "$editedFields", n: { $sum: 1 } } }
])
```
Offline: `npm run eval:listing` runs the golden set through the production code path (drafter, schema validation, sanitizer) and fails on money accuracy below the bar or any false fill. The set has deliberate traps (weekend-only price, prompt injection, number words, Hinglish).

## Consequences
- Provider choice is config, not code: the same guardrails and eval apply to every provider, so models can be compared on the golden set.
- Easier: onboarding a shop's inventory; a bad model answer cannot publish by itself; the provider is swappable behind `ListingDrafter`; the whole flow runs with a regex stub and no key.
- Harder: photos go to the model provider (EXIF stripped by re-encoding, nothing retained by us); the rate limit is per instance like the auth limiter (same known limit, a Redis store is the fix).
- `condition` is not a Sku field, so the model mentions visible condition in the description instead of a new column.
- Not built (TBI): storing photos on the listing (needs image upload), photo cases in the eval (needs labelled images), a server-side speech option, a shop-filtered "My listings" endpoint.

## Eval results (2026-12-05, transcript cases)
Golden set: 14 cases (8 basic, 6 hard/trap). Same production code path (provider, schema validation, sanitizer).

| Provider / model | Answered | Title | Category | Price | Deposit | Qty | False fills | Latency p50 / max |
|---|---|---|---|---|---|---|---|---|
| fake (regex stub) | 14/14 | 86% | 86% | 86% | 86% | 86% | 0 | 0 ms |
| gemini-3.5-flash-lite | 14/14 | 100% | 100% | 100% | 100% | 100% | 0 | 3.4 s / 4.3 s |
| groq: qwen/qwen3.8-27b | 14/14 | 100% | 100% | 100% | 100% | 100% | 0 | 0.55 s / 1.06 s |
| gemini-flash-latest (a full Flash model) | 6/14 before the free-tier quota ran out | not comparable | | | | | 0 | 4.9 s / 7.6 s |

Decision: both `gemini-3.5-flash-lite` and Groq `qwen/qwen3.8-27b` score 14/14 with 0 false fills, so accuracy no longer separates them; latency does (3.4 s vs 0.55 s median). Groq is the better choice for the interactive Fill-with-AI button; Gemini stays as the second provider. Provider is config (`LISTING_AI_PROVIDER`), not code. The set is saturated: the next step is harder cases (and photo cases), not more of the same.

Caveats, so the numbers are not over-read:
- 14 cases written by the author is a smoke test, not a benchmark. 100% here does not mean 100% in production.
- Two golden checks were adjusted after the first real run (a plural-insensitive title match; `acceptCategory` for the ambiguous "party speaker"). Both were measurement problems, not model errors, but they were changed after seeing results.
- Transcript only. Photo inputs are not evaluated yet (needs labelled images).
- The first run hit 429/503 from the provider; the runner now paces and retries, and marks a run inconclusive if any case errors.
