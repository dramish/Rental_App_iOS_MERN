import request from 'supertest';
import { createApp } from '../src/app';
import { setServices } from '../src/services';
import type { ListingDrafter } from '../src/modules/listings/listing.drafter';
import { ListingDraftEvent } from '../src/modules/listings/listingDraftEvent.model';
import { Sku } from '../src/modules/skus/sku.model';
import { clearDb, makeUser, startDb, stopDb } from './helpers';

const app = createApp();
const note = 'Renting out my Canon EOS R50 with kit lens, 800 rupees a day, 5,000 refundable deposit, 2 units';

beforeAll(startDb, 120_000);
afterAll(stopDb);

async function withDrafter(drafter?: ListingDrafter) {
  const svc = await clearDb();
  if (drafter) setServices({ ...svc, listingDrafter: drafter });
}

const hallucinating: ListingDrafter = {
  name: 'stub',
  draft: async () => ({
    title: 'Canon EOS R50',
    description: null,
    category: 'cameras',
    dailyRate: 1500,
    securityDeposit: 20000,
    quantity: 4,
    confidence: { title: 0.9, category: 0.9, dailyRate: 0.99, securityDeposit: 0.99, quantity: 0.99 },
  }),
};

describe('POST /v1/listings/draft', () => {
  it('401 without a token, 403 for a customer', async () => {
    await withDrafter();
    await request(app).post('/v1/listings/draft').send({ transcript: note }).expect(401);
    const customer = await makeUser('customer');
    await request(app).post('/v1/listings/draft').set(customer.auth).send({ transcript: note }).expect(403);
  });

  it('400 when there is neither a photo nor a note', async () => {
    await withDrafter();
    const shop = await makeUser('shop');
    const res = await request(app).post('/v1/listings/draft').set(shop.auth).send({}).expect(400);
    expect(res.body.error.code).toBe('validation_error');
  });

  it('returns a draft in minor units with a draftId, and stores an event without the transcript', async () => {
    await withDrafter();
    const shop = await makeUser('shop');
    const res = await request(app).post('/v1/listings/draft').set(shop.auth).send({ transcript: note }).expect(200);
    expect(res.body.draft).toMatchObject({ category: 'cameras', dailyPriceMinor: 80000, depositMinor: 500000, totalQty: 2 });
    expect(res.body.missingFields).toEqual(expect.arrayContaining(['description']));
    const ev = await ListingDraftEvent.findById(res.body.draftId).lean();
    expect(ev).toBeTruthy();
    expect(JSON.stringify(ev)).not.toContain('refundable deposit'); // transcript is never persisted
  });

  it('photo only: invented price, deposit and quantity never reach the client', async () => {
    await withDrafter(hallucinating);
    const shop = await makeUser('shop');
    const res = await request(app)
      .post('/v1/listings/draft')
      .set(shop.auth)
      .send({ images: [{ mediaType: 'image/jpeg', data: 'QUJD' }] })
      .expect(200);
    expect(res.body.draft.dailyPriceMinor).toBeNull();
    expect(res.body.draft.depositMinor).toBeNull();
    expect(res.body.draft.totalQty).toBeNull();
    expect(res.body.missingFields).toEqual(expect.arrayContaining(['dailyPriceMinor', 'depositMinor', 'totalQty']));
  });

  it('accepts a payload larger than the global 100kb limit (photos), for shops only', async () => {
    await withDrafter();
    const shop = await makeUser('shop');
    const big = 'A'.repeat(400_000);
    await request(app).post('/v1/listings/draft').set(shop.auth).send({ images: [{ mediaType: 'image/jpeg', data: big }], transcript: note }).expect(200);
    const customer = await makeUser('customer');
    await request(app).post('/v1/listings/draft').set(customer.auth).send({ images: [{ mediaType: 'image/jpeg', data: big }] }).expect(403);
  });

  it('a malformed model answer becomes a 502 the app can turn into the manual fallback', async () => {
    await withDrafter({ name: 'stub', draft: async () => ({ nonsense: true }) });
    const shop = await makeUser('shop');
    const res = await request(app).post('/v1/listings/draft').set(shop.auth).send({ transcript: note }).expect(502);
    expect(res.body.error.code).toBe('draft_invalid_output');
  });

  it('never creates a Sku by itself', async () => {
    await withDrafter();
    const shop = await makeUser('shop');
    await request(app).post('/v1/listings/draft').set(shop.auth).send({ transcript: note }).expect(200);
    expect(await Sku.countDocuments()).toBe(0);
  });
});

describe('POST /v1/skus (publish)', () => {
  const body = { title: 'Canon EOS R50', category: 'cameras', totalQty: 2, dailyPriceMinor: 90000, depositMinor: 500000 };

  it('requires an Idempotency-Key and publishes once per key', async () => {
    await withDrafter();
    const shop = await makeUser('shop');
    await request(app).post('/v1/skus').set(shop.auth).send(body).expect(400);
    const a = await request(app).post('/v1/skus').set(shop.auth).set('Idempotency-Key', 'pub-1').send(body).expect(201);
    const b = await request(app).post('/v1/skus').set(shop.auth).set('Idempotency-Key', 'pub-1').send(body).expect(201);
    expect(b.headers['idempotent-replayed']).toBe('true');
    expect(b.body._id).toBe(a.body._id);
    expect(await Sku.countDocuments()).toBe(1);
  });

  it('records which AI-filled fields the shop edited before publishing', async () => {
    await withDrafter();
    const shop = await makeUser('shop');
    const draft = await request(app).post('/v1/listings/draft').set(shop.auth).send({ transcript: note }).expect(200);
    // Shop changes the daily price (800 -> 900) and fills the description the AI left empty.
    const res = await request(app)
      .post('/v1/skus')
      .set(shop.auth)
      .set('Idempotency-Key', 'pub-2')
      .send({ ...body, description: 'Comes with a bag', aiDraftId: draft.body.draftId })
      .expect(201);
    expect(res.body.aiDraftId).toBeUndefined(); // not stored on the Sku
    const ev = await ListingDraftEvent.findById(draft.body.draftId).lean();
    expect(ev?.editedFields).toEqual(expect.arrayContaining(['dailyPriceMinor']));
    expect(ev?.filledManuallyFields).toEqual(expect.arrayContaining(['description']));
    expect(String(ev?.publishedSkuId)).toBe(res.body._id);
  });

  it('a bad aiDraftId never blocks publishing', async () => {
    await withDrafter();
    const shop = await makeUser('shop');
    await request(app).post('/v1/skus').set(shop.auth).set('Idempotency-Key', 'pub-3').send({ ...body, aiDraftId: 'a'.repeat(24) }).expect(201);
  });
});
