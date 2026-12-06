<p align="center"><img src="docs/banner.svg" alt="Lend" width="100%"></p>

# Lend

A rental marketplace with doorstep delivery and pickup. Shops list rentable inventory, customers book a date range, drivers deliver and collect, and everyone follows the order live.

**Backend:** Node, Express, TypeScript, MongoDB (replica set, transactions), Redis, BullMQ, WebSocket (`ws`), Zod, Stripe (test mode).
**iOS:** SwiftUI, iOS 17+, `@Observable`, modular Swift packages, SwiftData, CoreLocation, ActivityKit (Live Activities), APNs.

## Architecture

```mermaid
flowchart LR
  C[Customer app<br/>SwiftUI] -->|REST /v1| API
  D[Driver app<br/>SwiftUI] -->|REST + location batches| API
  C <-->|WebSocket /ws| API
  D <-->|WebSocket /ws| API
  subgraph Backend
    API[Express API + WS hub] --> M[(MongoDB<br/>replica set)]
    API <-->|pub/sub fan-out| R[(Redis)]
    API --> Q[BullMQ]
    Q --> W[Workers<br/>hold expiry, dispatch,<br/>overdue, payment actions]
    W --> M
  end
  API -->|PaymentIntent| S[Stripe]
  S -->|webhook| API
  W -->|APNs| P[Push + Live Activity]
  P --> C
```

More detail in `docs/architecture.md`.

## What it does
- **Browse and book.** Search, cursor pagination, a date-range availability check, and an all-or-nothing reservation across items.
- **Two-leg order lifecycle.** Delivery, rental, return pickup, inspection, settlement, with overdue handling. The full state machine is data, with every transition audited.
- **Money.** One card authorization for rent + deposit. At settlement we capture rent + late fee + damage (capped at the authorization); the rest of the hold is released.
- **Drivers.** Nearest-driver offers with a 30s expiry and re-offer, atomic accept, live location streaming that is battery-aware and replays after being offline.
- **AI Quick List (shops).** Photo + voice note to a pre-filled listing form. The model drafts, the server sanitizes (it never trusts a price the speaker did not say), and the shop confirms before anything goes live. See ADR 0007.
- **Guest browsing.** The customer app opens straight to the catalog; sign-in is requested only when someone rents or opens Orders/Account, then the rental continues where they left off.
- **Live.** Order status and driver position over WebSocket, an ETA, a Live Activity on the lock screen and Dynamic Island, push notifications with deep links.

## Hard problems solved (each has a test; see Status for what has been run)
| Problem | Approach | Where |
|---|---|---|
| Double booking under concurrency | Per-day capacity buckets, conditional `$inc`, one Mongo transaction for the whole cart. the test fires 100 parallel requests for 10 units and asserts exactly 10 win | `availability.service.ts`, `availability.concurrency.test.ts`, ADR 0001 |
| Retried requests must not act twice | `Idempotency-Key` on HTTP, a key on every state transition, webhook event dedupe | `idempotency.ts`, `order.service.ts`, `payments.service.ts`, ADR 0002 |
| Exactly-once release / confirm vs hold-expiry race | Conditional state flips; only the winner touches the buckets | `releaseReservations`, `confirmReservations` |
| Late payment after the hold expired | Transition is illegal, so the authorization is released, never captured | `handleProviderEvent` |
| Two drivers, one job | One-at-a-time offers, conditional `OPEN -> OFFERED -> ASSIGNED`, expiry job | `dispatch.service.ts`, ADR 0005 |
| Noisy, replayed, out-of-order GPS | `seq` ordering, accuracy/throttle/jitter filter judged by `recordedAt`, latest-only fan-out | `location.service.ts`, ADR 0006 |
| Reconnects and missed events | Socket is a hint; versions/seq trigger a REST resync; backoff with jitter | `hub.ts`, `RealtimeClient.swift`, ADR 0003 |
| Token theft | Rotating refresh tokens, reuse detection revokes the family; single in-flight refresh on iOS | `auth.service.ts`, `APIClient.swift`, ADR 0004 |
| Sign in with Apple safely | Verify against Apple's JWKS, bind with a nonce, key users by `sub` not email | `apple.ts` |

## Run the backend
```bash
cp backend/.env.example backend/.env
docker compose up --build            # api :3000, mongo replica set, redis
curl localhost:3000/health
cd backend && npm ci && npm test     # tests use an in-memory Mongo replica set
```
With `PAYMENT_PROVIDER=fake` (the default) no Stripe account is needed: after placing an order call `POST /v1/dev/payments/:orderId/authorize` (the customer app has a "Simulate payment" button in debug builds).

## Run the iOS apps
```bash
brew install xcodegen
cd ios && xcodegen && open Lend.xcodeproj
```
Run `LendCustomer` and `LendDriver` (and `LendShop` for Quick List) in simulators against `http://localhost:3000`. For push, Sign in with Apple and Live Activities on a device, set your team in `ios/project.yml` and fill the Apple values in `backend/.env`.

## AI Quick List

Shop app: **New listing > Quick List with AI**. Add up to 5 photos and/or speak or type a note ("3 Canon R50 kits, ₹800 a day, ₹5,000 deposit"). `POST /v1/listings/draft` returns a draft with per-field confidence; the form pre-fills with AI badges, highlights what is missing or low confidence, and will not enable Publish until the AI-filled price and deposit are confirmed. Publish is the normal `POST /v1/skus` with an `Idempotency-Key`.

```
# The default is a regex stub, so everything runs with no key. To use a real model:
#   - `npm run dev` / `npm run eval:listing` (in backend/) read backend/.env (Node 22.9+)
#   - `docker compose up` reads the shell or a .env file next to docker-compose.yml (repo root)
LISTING_AI_PROVIDER=gemini      # fake | gemini | groq | anthropic | openai-compatible
GEMINI_API_KEY=...              # or GROQ_API_KEY (provider=groq, free), ANTHROPIC_API_KEY (provider=anthropic)
LISTING_AI_MODEL=               # optional, defaults to gemini-3.5-flash-lite / claude-haiku-5-5

cd backend && npm run eval:listing -- --tag=all   # golden-set accuracy, false-fill rate, latency
```

Keep keys in those gitignored `.env` files. Never commit them. The eval prints `provider=...` on its last block: if it says `fake`, your key was not picked up.

## Status and honest gaps
- Mongo-backed tests, the Stripe provider, APNs delivery and the Xcode app targets must be verified in your environment (CI runs the backend and package tests).
- Not built: image upload (proof-of-delivery currently sends a placeholder URL in debug builds only; Quick List photos are used for the draft and not stored), Stripe PaymentSheet in the app (the server side is done), a full shop dashboard (the `LendShop` app is the create-listing flow only), ratings, multi-city.
- Quick List: verified by CI (Swift packages, simulator builds of all three apps, backend tests with a real in-memory MongoDB). Not run anywhere yet: live Gemini/Anthropic calls. Run `npm run eval:listing -- --tag=all` with a real key for real quality numbers. Photo evals need labelled images (TBI).
- See `docs/architecture.md` for known limits (per-instance rate limiting, UTC-day granularity, authorization expiry on long rentals, no transactional outbox).

## Docs
- `docs/architecture.md`: system diagram, lifecycle, money model, limits
- `docs/adr/`: decision records (0007: AI Quick List)
