import { AnthropicListingDrafter, FakeListingDrafter, GeminiListingDrafter, OpenAICompatListingDrafter, createListingDrafter, extractJson, toolInputSchema, type ListingDrafter } from '../src/modules/listings/listing.drafter';
import { BASE_CATEGORIES, extractNumbers, normalizeCategory, runDraft, sanitizeDraft } from '../src/modules/listings/listing.service';
import { diffDraft } from '../src/modules/listings/listing.outcome';
import { draftRequestSchema, type RawDraft } from '../src/modules/listings/listing.schemas';
import { AppError } from '../src/utils/errors';

const raw = (over: Partial<RawDraft> = {}): RawDraft => ({
  title: 'Canon EOS R50 with kit lens',
  description: 'Mirrorless camera with kit lens, in good condition.',
  category: 'cameras',
  dailyRate: 800,
  securityDeposit: 5000,
  quantity: 2,
  confidence: { title: 0.95, description: 0.8, category: 0.9, dailyRate: 0.95, securityDeposit: 0.95, quantity: 0.9 },
  ...over,
});
const note = 'Renting out my Canon EOS R50 with kit lens, 800 rupees a day, 5,000 refundable deposit, 2 units';
const ctx = { transcript: note, categories: BASE_CATEGORIES };

describe('extractNumbers', () => {
  it('reads digits, commas, k, lakh and number words', () => {
    expect(extractNumbers('₹5,000 deposit')).toContain(5000);
    expect(extractNumbers('5k deposit')).toContain(5000);
    expect(extractNumbers('1.5 lakh')).toContain(150000);
    expect(extractNumbers('rent it for 800 a day')).toContain(800);
    expect(extractNumbers('I have three of them')).toContain(3);
  });
});

describe('normalizeCategory', () => {
  it('reuses existing categories, ignoring case and plural, else falls back to other', () => {
    expect(normalizeCategory('Camera', BASE_CATEGORIES)).toEqual({ value: 'cameras', exact: true });
    expect(normalizeCategory('TOOLS', BASE_CATEGORIES)).toEqual({ value: 'tools', exact: true });
    expect(normalizeCategory('musical instruments', BASE_CATEGORIES)).toEqual({ value: 'other', exact: false });
  });
});

describe('sanitizeDraft (the trust boundary)', () => {
  it('converts rupees to integer minor units', () => {
    const s = sanitizeDraft(raw({ dailyRate: 799.5 }), { ...ctx, transcript: note.replace('800', '799.5') });
    expect(s.draft.dailyPriceMinor).toBe(79950);
    expect(s.draft.depositMinor).toBe(500000);
    expect(s.draft.totalQty).toBe(2);
    expect(Number.isInteger(s.draft.dailyPriceMinor)).toBe(true);
  });

  it('photo only: price, deposit and quantity are forced to null even if the model made them up', () => {
    const s = sanitizeDraft(raw(), { transcript: '', categories: BASE_CATEGORIES });
    expect(s.draft.dailyPriceMinor).toBeNull();
    expect(s.draft.depositMinor).toBeNull();
    expect(s.draft.totalQty).toBeNull();
    expect(s.missingFields).toEqual(expect.arrayContaining(['dailyPriceMinor', 'depositMinor', 'totalQty']));
    expect(s.draft.title).toBe('Canon EOS R50 with kit lens'); // the photo may still name the item
  });

  it('a number the speaker never said is kept but flagged low confidence', () => {
    const s = sanitizeDraft(raw({ dailyRate: 1200 }), ctx); // note says 800, model says 1200
    expect(s.draft.dailyPriceMinor).toBe(120000);
    expect(s.confidence.dailyPriceMinor).toBeLessThan(0.6);
    expect(s.lowConfidenceFields).toContain('dailyPriceMinor');
  });

  it('drops implausible amounts instead of passing them on', () => {
    const s = sanitizeDraft(raw({ dailyRate: 9_999_999 }), { ...ctx, transcript: `${note} 9999999` });
    expect(s.draft.dailyPriceMinor).toBeNull();
    expect(s.missingFields).toContain('dailyPriceMinor');
  });

  it('computes missing and low-confidence itself and ignores model-claimed completeness', () => {
    const s = sanitizeDraft(raw({ securityDeposit: null, confidence: { title: 0.3 } }), ctx);
    expect(s.missingFields).toContain('depositMinor');
    expect(s.lowConfidenceFields).toContain('title');
  });

  it('unknown category becomes other and is flagged', () => {
    const s = sanitizeDraft(raw({ category: 'musical instruments' }), ctx);
    expect(s.draft.category).toBe('other');
    expect(s.lowConfidenceFields).toContain('category');
  });

  it('strips control characters from text fields', () => {
    const s = sanitizeDraft(raw({ title: 'Drill\u0000\n  set' }), ctx);
    expect(s.draft.title).toBe('Drill set');
  });
});

describe('runDraft', () => {
  const stub = (fn: ListingDrafter['draft']): ListingDrafter => ({ name: 'stub', draft: fn });
  const req = draftRequestSchema.parse({ transcript: note });
  const base = { categories: BASE_CATEGORIES, timeoutMs: 200 };

  it('returns a sanitized draft', async () => {
    const out = await runDraft(req, { ...base, drafter: stub(async () => raw()) });
    expect(out.draft.dailyPriceMinor).toBe(80000);
    expect(out.missingFields).toEqual([]);
  });

  it('rejects output that does not match the schema (502, manual fallback message)', async () => {
    const p = runDraft(req, { ...base, drafter: stub(async () => ({ title: 5 })) });
    await expect(p).rejects.toMatchObject({ status: 502, code: 'draft_invalid_output' });
  });

  it('maps a provider failure to 502 draft_unavailable', async () => {
    const p = runDraft(req, { ...base, drafter: stub(async () => { throw new Error('boom'); }) });
    await expect(p).rejects.toMatchObject({ status: 502, code: 'draft_unavailable' });
  });

  it('times out even if the drafter ignores the abort signal (504)', async () => {
    const p = runDraft(req, { ...base, timeoutMs: 30, drafter: stub(() => new Promise(() => undefined)) });
    await expect(p).rejects.toMatchObject({ status: 504, code: 'draft_timeout' });
  });

  it('errors are AppErrors the error handler can render', async () => {
    const e = await runDraft(req, { ...base, drafter: stub(async () => null) }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(AppError);
  });
});

describe('draftRequestSchema', () => {
  it('needs at least one photo or a note', () => {
    expect(draftRequestSchema.safeParse({}).success).toBe(false);
    expect(draftRequestSchema.safeParse({ transcript: '   ' }).success).toBe(false);
    expect(draftRequestSchema.safeParse({ transcript: 'a drill' }).success).toBe(true);
    expect(draftRequestSchema.safeParse({ images: [{ mediaType: 'image/jpeg', data: 'AAAA' }] }).success).toBe(true);
  });
  it('rejects more than 5 photos and non-image media types', () => {
    const img = { mediaType: 'image/jpeg', data: 'AAAA' };
    expect(draftRequestSchema.safeParse({ images: Array(6).fill(img) }).success).toBe(false);
    expect(draftRequestSchema.safeParse({ images: [{ mediaType: 'application/pdf', data: 'AAAA' }] }).success).toBe(false);
  });
});

describe('AnthropicListingDrafter', () => {
  it('forces the tool call and sends the photos as base64 image blocks', async () => {
    let sent: any;
    const fetchImpl = (async (_url: string, init: { body: string }) => {
      sent = JSON.parse(init.body);
      return { ok: true, status: 200, json: async () => ({ content: [{ type: 'tool_use', input: raw() }] }) } as Response;
    }) as unknown as typeof fetch;
    const d = new AnthropicListingDrafter({ apiKey: 'k', model: 'm', fetchImpl });
    const out = await d.draft({ images: [{ mediaType: 'image/jpeg', data: 'QUJD' }], transcript: note, categories: ['tools'] });
    expect(out).toEqual(raw());
    expect(sent.tool_choice).toEqual({ type: 'tool', name: 'submit_listing_draft' });
    expect(sent.messages[0].content[0]).toMatchObject({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'QUJD' } });
    expect(sent.tools[0].input_schema.properties.dailyRate).toBeDefined();
  });

  it('does not leak the provider body on an HTTP error', async () => {
    const fetchImpl = (async () => ({ ok: false, status: 529, text: async () => 'secret echo' }) as unknown as Response) as unknown as typeof fetch;
    const d = new AnthropicListingDrafter({ apiKey: 'k', model: 'm', fetchImpl });
    const e = await d.draft({ images: [], transcript: 'x', categories: [] }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(AppError);
    expect((e as AppError).message).not.toContain('secret');
  });

  it('generates the tool schema from the Zod schema', () => {
    const s = toolInputSchema() as { properties: Record<string, unknown>; $schema?: string };
    expect(Object.keys(s.properties)).toEqual(expect.arrayContaining(['title', 'dailyRate', 'securityDeposit', 'quantity', 'confidence']));
    expect(s.$schema).toBeUndefined();
  });
});

describe('FakeListingDrafter', () => {
  it('parses a typical note end to end through the sanitizer', async () => {
    const fake = new FakeListingDrafter();
    const out = await runDraft(draftRequestSchema.parse({ transcript: note }), { drafter: fake, categories: BASE_CATEGORIES, timeoutMs: 500 });
    expect(out.draft).toMatchObject({ category: 'cameras', dailyPriceMinor: 80000, depositMinor: 500000, totalQty: 2 });
    expect(out.draft.title).toMatch(/Canon EOS R50/);
  });
});

describe('diffDraft', () => {
  it('separates edited AI fields from fields the shop filled by hand', () => {
    const d = diffDraft(
      { title: 'Canon R50', category: 'cameras', dailyPriceMinor: 80000, depositMinor: null, totalQty: null, description: 'x' },
      { title: 'Canon R50', category: 'cameras', dailyPriceMinor: 90000, depositMinor: 500000, totalQty: null, description: 'x' },
    );
    expect(d.edited).toEqual(['dailyPriceMinor']);
    expect(d.filledManually).toEqual(['depositMinor']);
  });
});

describe('GeminiListingDrafter', () => {
  const fakeFetch = (body: unknown, ok = true) => {
    const calls: { url: string; init: any }[] = [];
    const fetchImpl = (async (url: string, init: unknown) => {
      calls.push({ url, init });
      return { ok, status: ok ? 200 : 429, json: async () => body } as Response;
    }) as unknown as typeof fetch;
    return { calls, fetchImpl };
  };
  const reply = (text: string) => ({ candidates: [{ content: { parts: [{ text }] } }] });

  it('sends photos as inline_data, the key in a header (not the URL), and parses fenced JSON', async () => {
    const { calls, fetchImpl } = fakeFetch(reply('```json\n' + JSON.stringify(raw()) + '\n```'));
    const d = new GeminiListingDrafter({ apiKey: 'secret-key', model: 'gemini-x', fetchImpl });
    const out = await d.draft({ images: [{ mediaType: 'image/jpeg', data: 'QUJD' }], transcript: note, categories: ['tools'] });
    expect(out).toEqual(raw());
    expect(calls[0]?.url).toContain('models/gemini-x:generateContent');
    expect(calls[0]?.url).not.toContain('secret-key');
    expect(calls[0]?.init.headers['x-goog-api-key']).toBe('secret-key');
    const sent = JSON.parse(calls[0]?.init.body);
    expect(sent.contents[0].parts[0]).toEqual({ inline_data: { mime_type: 'image/jpeg', data: 'QUJD' } });
    expect(sent.generationConfig.responseMimeType).toBe('application/json');
  });

  it('turns unparseable output into a schema failure, and HTTP errors into AppError without the body', async () => {
    const bad = new GeminiListingDrafter({ apiKey: 'k', model: 'm', fetchImpl: fakeFetch(reply('not json')).fetchImpl });
    const raw1 = await bad.draft({ images: [], transcript: 'x', categories: [] });
    await expect(runDraft(draftRequestSchema.parse({ transcript: 'x' }), { categories: [], timeoutMs: 200, drafter: { name: 'g', draft: async () => raw1 } })).rejects.toMatchObject({ code: 'draft_invalid_output' });
    const down = new GeminiListingDrafter({ apiKey: 'k', model: 'm', fetchImpl: fakeFetch({}, false).fetchImpl });
    await expect(down.draft({ images: [], transcript: 'x', categories: [] })).rejects.toBeInstanceOf(AppError);
    // the provider's own message reaches the log, via the thrown error
    const notFound = (async () => ({ ok: false, status: 404, text: async () => JSON.stringify({ error: { message: 'models/x is not found' } }) }) as unknown as Response) as unknown as typeof fetch;
    const nf = new GeminiListingDrafter({ apiKey: 'k', model: 'x', fetchImpl: notFound });
    await expect(nf.draft({ images: [], transcript: 'x', categories: [] })).rejects.toThrow(/404: models\/x is not found/);
  });

  it('createListingDrafter picks the provider and refuses a missing key', () => {
    expect(createListingDrafter({ provider: 'fake' }).name).toBe('fake');
    expect(createListingDrafter({ provider: 'gemini', geminiApiKey: 'k' }).name).toBe('gemini:gemini-3.5-flash-lite');
    expect(createListingDrafter({ provider: 'gemini', geminiApiKey: 'k', model: '' }).name).toBe('gemini:gemini-3.5-flash-lite'); // compose passes '' when unset
    expect(() => createListingDrafter({ provider: 'gemini' })).toThrow(/GEMINI_API_KEY/);
    expect(() => createListingDrafter({ provider: 'anthropic' })).toThrow(/ANTHROPIC_API_KEY/);
  });
});

describe('extractJson', () => {
  it('handles fences, <think> blocks and surrounding prose, and returns undefined when there is no object', () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson('<think>hmm {not json}</think>\n{"a":2}')).toEqual({ a: 2 });
    expect(extractJson('Here you go: {"a":3} done')).toEqual({ a: 3 });
    expect(extractJson('no json here')).toBeUndefined();
    expect(extractJson('{broken')).toBeUndefined();
  });
});

describe('OpenAICompatListingDrafter (Groq and friends)', () => {
  const mock = (reply: unknown, ok = true, status = 200) => {
    const calls: { url: string; init: any }[] = [];
    const fetchImpl = (async (url: string, init: unknown) => {
      calls.push({ url, init });
      return { ok, status, json: async () => reply, text: async () => JSON.stringify(reply) } as Response;
    }) as unknown as typeof fetch;
    return { calls, fetchImpl };
  };
  const ok = (obj: unknown) => ({ choices: [{ message: { content: JSON.stringify(obj) } }] });

  it('text only: plain string content, the text model, bearer auth, JSON mode', async () => {
    const { calls, fetchImpl } = mock(ok(raw()));
    const d = new OpenAICompatListingDrafter({ name: 'groq', baseUrl: 'https://api.groq.com/openai/v1/', apiKey: 'secret', model: 'text-m', visionModel: 'vision-m', fetchImpl });
    expect(await d.draft({ images: [], transcript: note, categories: ['tools'] })).toEqual(raw());
    expect(calls[0]?.url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(calls[0]?.init.headers.authorization).toBe('Bearer secret');
    const sent = JSON.parse(calls[0]?.init.body);
    expect(sent.model).toBe('text-m');
    expect(typeof sent.messages[1].content).toBe('string');
    expect(sent.response_format).toEqual({ type: 'json_object' });
    expect(sent.messages[0].role).toBe('system');
  });

  it('with photos: switches to the vision model and sends data-URL image parts', async () => {
    const { calls, fetchImpl } = mock(ok(raw()));
    const d = new OpenAICompatListingDrafter({ name: 'groq', baseUrl: 'https://x/v1', apiKey: 'k', model: 'text-m', visionModel: 'vision-m', fetchImpl });
    await d.draft({ images: [{ mediaType: 'image/jpeg', data: 'QUJD' }], transcript: note, categories: [] });
    const sent = JSON.parse(calls[0]?.init.body);
    expect(sent.model).toBe('vision-m');
    expect(sent.messages[1].content[0]).toEqual({ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUJD' } });
  });

  it('surfaces the provider message on errors, and unreadable content becomes a schema failure', async () => {
    const bad = new OpenAICompatListingDrafter({ name: 'groq', baseUrl: 'https://x/v1', apiKey: 'k', model: 'm', fetchImpl: mock({ error: { message: 'model_not_found' } }, false, 404).fetchImpl });
    await expect(bad.draft({ images: [], transcript: 'x', categories: [] })).rejects.toThrow(/404: model_not_found/);
    const junk = new OpenAICompatListingDrafter({ name: 'groq', baseUrl: 'https://x/v1', apiKey: 'k', model: 'm', fetchImpl: mock({ choices: [{ message: { content: 'sorry, no' } }] }).fetchImpl });
    expect(await junk.draft({ images: [], transcript: 'x', categories: [] })).toBeUndefined();
  });

  it('factory: groq preset and generic provider, both refuse missing settings', () => {
    expect(createListingDrafter({ provider: 'groq', groqApiKey: 'k' }).name).toBe('groq:llama-3.3-70b-versatile+qwen/qwen3.8-27b');
    expect(createListingDrafter({ provider: 'groq', groqApiKey: 'k', model: 'm', visionModel: 'v' }).name).toBe('groq:m+v');
    expect(() => createListingDrafter({ provider: 'groq' })).toThrow(/GROQ_API_KEY/);
    expect(createListingDrafter({ provider: 'openai-compatible', baseUrl: 'http://localhost:11434/v1', apiKey: 'ollama', model: 'llama3.2-vision' }).name).toBe('openai-compatible:llama3.2-vision');
    expect(() => createListingDrafter({ provider: 'openai-compatible', model: 'm' })).toThrow(/LISTING_AI_BASE_URL/);
  });
});
