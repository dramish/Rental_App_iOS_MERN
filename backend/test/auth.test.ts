import os from 'os';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { createApp } from '../src/app';
import { RefreshToken } from '../src/modules/auth/refreshToken.model';
import { setAppleVerifier } from '../src/modules/auth/apple';
import { AppError } from '../src/utils/errors';
import { User } from '../src/modules/auth/user.model';

let replSet: MongoMemoryReplSet;
const app = createApp();

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  // Workaround for NODE-7832 (mongodb driver >= 7.6 under Jest); see test/helpers.ts.
  await mongoose.connect(replSet.getUri(), { runtimeAdapters: { os } });
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

const creds = { email: 'a@example.com', password: 'password123', name: 'Asha' };

describe('auth', () => {
  it('registers, then logs in', async () => {
    const reg = await request(app).post('/v1/auth/register').send(creds).expect(201);
    expect(reg.body.accessToken).toBeDefined();
    await request(app).post('/v1/auth/login').send({ email: creds.email, password: creds.password }).expect(200);
    await request(app).post('/v1/auth/login').send({ email: creds.email, password: 'wrong-pass' }).expect(401);
  });

  it('rejects duplicate email and invalid payloads', async () => {
    await request(app).post('/v1/auth/register').send(creds).expect(409);
    await request(app).post('/v1/auth/register').send({ email: 'nope', password: '1' }).expect(400);
  });

  it('rotates refresh tokens and detects reuse (revokes the whole family)', async () => {
    const login = await request(app)
      .post('/v1/auth/login')
      .send({ email: creds.email, password: creds.password })
      .expect(200);
    const t1: string = login.body.refreshToken;

    const rotated = await request(app).post('/v1/auth/refresh').send({ refreshToken: t1 }).expect(200);
    const t2: string = rotated.body.refreshToken;
    expect(t2).not.toEqual(t1);

    // Replaying the old token is theft: 401 and the family is revoked...
    const reuse = await request(app).post('/v1/auth/refresh').send({ refreshToken: t1 }).expect(401);
    expect(reuse.body.error.code).toBe('refresh_token_reuse');

    // ...so even the legitimately rotated token no longer works.
    await request(app).post('/v1/auth/refresh').send({ refreshToken: t2 }).expect(401);
    expect(await RefreshToken.countDocuments({ revokedAt: { $ne: null } })).toBeGreaterThan(0);
  });

  it('protects /me and catalog creation by role', async () => {
    await request(app).get('/v1/auth/me').expect(401);
    const login = await request(app)
      .post('/v1/auth/login')
      .send({ email: creds.email, password: creds.password })
      .expect(200);
    const token = login.body.accessToken;
    await request(app).get('/v1/auth/me').set('Authorization', `Bearer ${token}`).expect(200);
    // customer cannot create a SKU
    await request(app).post('/v1/skus').set('Authorization', `Bearer ${token}`).send({}).expect(403);
  });
});

describe('catalog pagination', () => {
  it('returns cursor pages without overlap', async () => {
    const shop = await request(app)
      .post('/v1/auth/register')
      .send({ email: 'shop@example.com', password: 'password123', name: 'Shop', role: 'shop' })
      .expect(201);
    const auth = { Authorization: `Bearer ${shop.body.accessToken}` };
    for (let i = 0; i < 5; i++) {
      await request(app)
        .post('/v1/skus')
        .set(auth)
        .set('Idempotency-Key', `seed-sku-${i}`)
        .send({ title: `Drill ${i}`, category: 'tools', totalQty: 2, dailyPriceMinor: 10000, depositMinor: 50000 })
        .expect(201);
    }
    const p1 = await request(app).get('/v1/skus?limit=3').expect(200);
    expect(p1.body.items).toHaveLength(3);
    expect(p1.body.nextCursor).toBeTruthy();
    const p2 = await request(app).get(`/v1/skus?limit=3&cursor=${p1.body.nextCursor}`).expect(200);
    expect(p2.body.items).toHaveLength(2);
    expect(p2.body.nextCursor).toBeNull();
    const ids = [...p1.body.items, ...p2.body.items].map((s: { _id: string }) => s._id);
    expect(new Set(ids).size).toBe(5);
  });
});

describe('Sign in with Apple', () => {
  afterEach(() => setAppleVerifier(async () => { throw new AppError(401, 'invalid_apple_token', 'Invalid Apple identity token'); }));

  it('creates a user on first login and reuses it afterwards, keyed by Apple sub (not email)', async () => {
    setAppleVerifier(async () => ({ sub: 'apple-sub-1', email: 'relay@privaterelay.appleid.com' }));
    const body = { identityToken: 'x'.repeat(40), nonce: 'raw-nonce-123', fullName: 'Asha B' };
    const first = await request(app).post('/v1/auth/apple').send(body).expect(200);
    const second = await request(app).post('/v1/auth/apple').send({ ...body, fullName: undefined }).expect(200);
    expect(second.body.user.id).toBe(first.body.user.id);
    expect(first.body.user.name).toBe('Asha B');
    expect(await User.countDocuments({ appleSub: 'apple-sub-1' })).toBe(1);
  });

  it('does not link to an existing email account (no takeover via email)', async () => {
    setAppleVerifier(async () => ({ sub: 'apple-sub-2', email: creds.email }));
    const res = await request(app).post('/v1/auth/apple').send({ identityToken: 'x'.repeat(40), nonce: 'raw-nonce-456' }).expect(200);
    const existing = await User.findOne({ email: creds.email });
    expect(res.body.user.id).not.toBe(String(existing!._id));
  });

  it('rejects an invalid token', async () => {
    setAppleVerifier(async () => { throw new AppError(401, 'invalid_apple_token', 'Invalid Apple identity token'); });
    await request(app).post('/v1/auth/apple').send({ identityToken: 'x'.repeat(40), nonce: 'raw-nonce-789' }).expect(401);
  });
});
