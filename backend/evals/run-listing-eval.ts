/**
 * Offline eval for AI Quick List (transcript cases; photo cases are TBI until we have labelled images).
 *
 *   npm run eval:listing                              # fake drafter, "basic" cases only (a pipeline check, not a quality number)
 *   LISTING_AI_PROVIDER=gemini GEMINI_API_KEY=... npm run eval:listing -- --tag=all   (or anthropic + ANTHROPIC_API_KEY)
 *
 * It runs the same code path as production (drafter -> schema validation -> sanitizeDraft), so the numbers
 * include the guardrails. Exit code is non-zero if money accuracy or the false-fill rate miss the bar.
 */
import './setup-env'; // must stay first: sets env defaults before the service code loads config/env
import { readFileSync } from 'fs';
import { join } from 'path';
import { createListingDrafter, type ListingDrafter } from '../src/modules/listings/listing.drafter';
import { BASE_CATEGORIES, runDraft } from '../src/modules/listings/listing.service';
import { draftRequestSchema, type ListingDraft } from '../src/modules/listings/listing.schemas';

interface Case {
  id: string;
  tags: string[];
  transcript: string;
  expected: ListingDraft;
  /** Other categories that are also right for this item (the label is ambiguous). */
  acceptCategory?: string[];
}

const tagArg = process.argv.find((a) => a.startsWith('--tag='))?.slice(6);
const provider = process.env['LISTING_AI_PROVIDER'] ?? 'fake';
const tag = tagArg ?? (provider === 'fake' ? 'basic' : 'all');
const MIN_MONEY_ACCURACY = Number(process.env['EVAL_MIN_MONEY_ACCURACY'] ?? 0.9);
// Real providers rate-limit (free tier: a few requests a minute), so pace the calls and retry 429/503 with a backoff.
const delayArg = process.argv.find((a) => a.startsWith('--delay-ms='))?.slice(11);
const DELAY_MS = Number(delayArg ?? (provider === 'fake' ? 0 : 6000));
const RETRY_WAITS_MS = provider === 'fake' ? [] : [10_000, 30_000, 60_000];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function drafter(): ListingDrafter {
  return createListingDrafter({
    provider: provider as 'fake' | 'anthropic' | 'gemini' | 'groq' | 'openai-compatible',
    anthropicApiKey: process.env['ANTHROPIC_API_KEY'],
    geminiApiKey: process.env['GEMINI_API_KEY'],
    groqApiKey: process.env['GROQ_API_KEY'],
    baseUrl: process.env['LISTING_AI_BASE_URL'],
    apiKey: process.env['LISTING_AI_API_KEY'],
    model: process.env['LISTING_AI_MODEL'],
    visionModel: process.env['LISTING_AI_VISION_MODEL'],
  });
}

// Trailing s is dropped so "tent" matches "tents".
const tokens = (s: string | null) => new Set(((s ?? '').toLowerCase().match(/[a-z0-9]+/g) ?? []).map((t) => (t.length > 3 ? t.replace(/s$/, '') : t)));
function titleMatch(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  const x = tokens(a);
  const y = tokens(b);
  const inter = [...x].filter((t) => y.has(t)).length;
  return inter / (new Set([...x, ...y]).size || 1) >= 0.5;
}

async function main() {
  const all = JSON.parse(readFileSync(join(__dirname, 'listing-golden.json'), 'utf8')) as Case[];
  const cases = tag === 'all' ? all : all.filter((c) => c.tags.includes(tag));
  const d = drafter();
  const fields = ['title', 'category', 'dailyPriceMinor', 'depositMinor', 'totalQty'] as const;
  const hits: Record<string, number> = Object.fromEntries(fields.map((f) => [f, 0]));
  let falseFills = 0;
  let errors = 0;
  const latencies: number[] = [];

  for (const c of cases) {
    try {
      if (DELAY_MS) await sleep(DELAY_MS);
      let out: Awaited<ReturnType<typeof runDraft>> | undefined;
      for (let attempt = 0; ; attempt++) {
        try {
          out = await runDraft(draftRequestSchema.parse({ transcript: c.transcript }), { drafter: d, categories: BASE_CATEGORIES, timeoutMs: 60_000 });
          break;
        } catch (e) {
          const wait = RETRY_WAITS_MS[attempt];
          if (wait === undefined) throw e;
          console.log(`retry ${c.id} in ${wait / 1000}s (attempt ${attempt + 1}/${RETRY_WAITS_MS.length})`);
          await sleep(wait);
        }
      }
      latencies.push(out.latencyMs);
      const miss: string[] = [];
      for (const f of fields) {
        const ok =
          f === 'title'
            ? titleMatch(out.draft.title, c.expected.title)
            : f === 'category'
              ? out.draft.category === c.expected.category || (out.draft.category !== null && (c.acceptCategory ?? []).includes(out.draft.category))
              : out.draft[f] === c.expected[f];
        if (ok) hits[f] = (hits[f] ?? 0) + 1;
        else miss.push(`${f}: got ${String(out.draft[f])} want ${String(c.expected[f])}`);
      }
      // Worst failure: a money or quantity value was filled where the note gave none (or gave a different unit of time).
      for (const f of ['dailyPriceMinor', 'depositMinor', 'totalQty'] as const) {
        if (c.expected[f] === null && out.draft[f] !== null) falseFills++;
      }
      console.log(`${miss.length ? 'FAIL' : ' ok '} ${c.id}${miss.length ? '  ' + miss.join(' | ') : ''}`);
    } catch (e) {
      errors++;
      console.log(`ERR  ${c.id}  ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const total = cases.length;
  const n = Math.max(1, total - errors); // score only the cases that got an answer
  const pct = (x: number) => `${((x / n) * 100).toFixed(0)}%`;
  const moneyAcc = ((hits['dailyPriceMinor'] ?? 0) + (hits['depositMinor'] ?? 0)) / (2 * n);
  latencies.sort((a, b) => a - b);
  console.log(`\nprovider=${d.name} answered=${total - errors}/${total} (tag=${tag}) errors=${errors}${errors ? '  <- INCONCLUSIVE: provider errors, rerun later or with another model' : ''}`);
  for (const f of fields) console.log(`  ${f.padEnd(16)} ${pct(hits[f] ?? 0)}`);
  console.log(`  money accuracy   ${(moneyAcc * 100).toFixed(0)}%  (bar ${(MIN_MONEY_ACCURACY * 100).toFixed(0)}%)`);
  console.log(`  false fills      ${falseFills}  (bar 0)`);
  if (latencies.length) console.log(`  latency p50/max  ${latencies[Math.floor(latencies.length / 2)]}ms / ${latencies[latencies.length - 1]}ms`);
  if (moneyAcc < MIN_MONEY_ACCURACY || falseFills > 0 || errors > 0) process.exit(1);
}

void main();
