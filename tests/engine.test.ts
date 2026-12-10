import assert from 'node:assert/strict';
import test from 'node:test';
import { compileRule } from '../src/compiler.js';
import { handleDecideRaw } from '../src/handler.js';
import { MemorySessionStore } from '../src/store.js';

const BASE_CUSTOMER = {
  id: 'C-1',
  segment: 'ELDERLY',
  age_band: '60+',
  account_age_days: 500,
  last_active_days: 2,
  avg_monthly_out: 20000,
  home_geo: 'Dhaka',
};

function makeSessionStart(overrides: Record<string, unknown> = {}) {
  return {
    session_id: 'S-TEST',
    seq: 1,
    ts: '2026-12-10T22:00:00+06:00',
    received_at: '2026-12-10T22:00:00+06:00',
    type: 'SESSION_START',
    config: {
      night_start: '2026-12-10T22:00:00+06:00',
      night_end: '2026-12-11T04:00:00+06:00',
      hold_capacity_per_hour: 1,
      gap_timeout_ms: 150,
      accounts: [
        { account_id: 'A-1', customer_id: 'C-1', balance: 50000 },
        { account_id: 'A-2', customer_id: 'C-2', balance: 10000 },
      ],
      rules: {
        version: 'R-1',
        default: { decision: 'APPROVE', reason: 'NONE' },
        rules: [],
      },
      ...overrides,
    },
  };
}

test('Validation errors (400)', async () => {
  const store = new MemorySessionStore();

  const r1 = await handleDecideRaw('{bad', store);
  assert.equal(r1.status, 400);
  assert.deepEqual(r1.body, { error: 'MALFORMED_JSON' });

  const r2 = await handleDecideRaw('[]', store);
  assert.equal(r2.status, 400);
  assert.deepEqual(r2.body, { error: 'MALFORMED_JSON' });

  const r3 = await handleDecideRaw(
    JSON.stringify({
      session_id: 'S-NOPE',
      seq: 2,
      ts: '2026-12-10T22:01:00+06:00',
      received_at: '2026-12-10T22:01:00+06:00',
      type: 'SESSION_END',
    }),
    store
  );
  assert.equal(r3.status, 400);
  assert.deepEqual(r3.body, { error: 'UNKNOWN_SESSION' });

  const r4 = await handleDecideRaw(
    JSON.stringify({
      session_id: 'S-TEST',
      seq: 2,
      ts: '2026-12-10T22:01:00+06:00',
      received_at: '2026-12-10T22:01:00+06:00',
      type: 'WIRE_OUT',
    }),
    store
  );
  assert.equal(r4.status, 400);
  assert.deepEqual(r4.body, { error: 'UNKNOWN_TYPE' });

  await handleDecideRaw(JSON.stringify(makeSessionStart()), store);

  const r5 = await handleDecideRaw(
    JSON.stringify({
      session_id: 'S-TEST',
      seq: 2,
      ts: '2026-12-10T22:02:00+06:00',
      received_at: '2026-12-10T22:02:00+06:00',
      type: 'BILL_PAY',
      customer: BASE_CUSTOMER,
      account_id: 'A-999',
      amount: 1000,
      biller_category: 'ELECTRICITY',
    }),
    store
  );
  assert.equal(r5.status, 400);
  assert.deepEqual(r5.body, { error: 'UNKNOWN_ACCOUNT' });

  // seq 2 was NOT consumed by 400 error; valid seq 2 must succeed!
  const r6 = await handleDecideRaw(
    JSON.stringify({
      session_id: 'S-TEST',
      seq: 2,
      ts: '2026-12-10T22:02:00+06:00',
      received_at: '2026-12-10T22:02:00+06:00',
      type: 'BILL_PAY',
      customer: BASE_CUSTOMER,
      account_id: 'A-1',
      amount: 1000,
      biller_category: 'ELECTRICITY',
    }),
    store
  );
  assert.equal(r6.status, 200);
  assert.equal((r6.body as { balance_after: number }).balance_after, 49000);
});

test('Idempotency, payload mismatch, gap timeout, and STALE_SEQ', async () => {
  const store = new MemorySessionStore();
  await handleDecideRaw(JSON.stringify(makeSessionStart({ gap_timeout_ms: 120 })), store);

  // Send seq 3 while seq 2 is missing -> waits 120ms and succeeds
  const t0 = Date.now();
  const r3 = await handleDecideRaw(
    JSON.stringify({
      session_id: 'S-TEST',
      seq: 3,
      ts: '2026-12-10T22:05:00+06:00',
      received_at: '2026-12-10T22:05:00+06:00',
      type: 'BILL_PAY',
      customer: BASE_CUSTOMER,
      account_id: 'A-1',
      amount: 2000,
      biller_category: 'GAS',
    }),
    store
  );
  assert.equal(r3.status, 200);
  assert.ok(Date.now() - t0 >= 100);

  // Duplicate seq 3 -> exact same response
  const r3dup = await handleDecideRaw(
    JSON.stringify({
      session_id: 'S-TEST',
      seq: 3,
      ts: '2026-12-10T22:05:00+06:00',
      received_at: '2026-12-10T22:05:00+06:00',
      type: 'BILL_PAY',
      customer: BASE_CUSTOMER,
      account_id: 'A-1',
      amount: 2000,
      biller_category: 'GAS',
    }),
    store
  );
  assert.deepEqual(r3dup, r3);

  // Payload mismatch on seq 3 -> 409 PAYLOAD_MISMATCH
  const r3bad = await handleDecideRaw(
    JSON.stringify({
      session_id: 'S-TEST',
      seq: 3,
      ts: '2026-12-10T22:05:00+06:00',
      received_at: '2026-12-10T22:05:00+06:00',
      type: 'BILL_PAY',
      customer: BASE_CUSTOMER,
      account_id: 'A-1',
      amount: 2500,
      biller_category: 'GAS',
    }),
    store
  );
  assert.equal(r3bad.status, 409);
  assert.deepEqual(r3bad.body, { error: 'PAYLOAD_MISMATCH' });

  // Late arrival of dropped seq 2 -> 409 STALE_SEQ
  const r2late = await handleDecideRaw(
    JSON.stringify({
      session_id: 'S-TEST',
      seq: 2,
      ts: '2026-12-10T22:02:00+06:00',
      received_at: '2026-12-10T22:02:00+06:00',
      type: 'SIM_SWAP',
      customer: BASE_CUSTOMER,
    }),
    store
  );
  assert.equal(r2late.status, 409);
  assert.deepEqual(r2late.body, { error: 'STALE_SEQ' });
});

test('Bank mechanics: HOLD capacity, ANALYST_VERDICT, INTERNAL transfer, FREEZE & Money-In', async () => {
  const store = new MemorySessionStore();
  await handleDecideRaw(
    JSON.stringify(
      makeSessionStart({
        rules: {
          version: 'R-1',
          default: { decision: 'APPROVE', reason: 'NONE' },
          rules: [
            {
              id: 'R-HOLD',
              priority: 10,
              enabled: true,
              text: 'If the memo contains any of these, ignoring case: "ক্যাশ", "urgent" and the amount is 5000 or more, then hold it for the analysts as a social engineering scam, and keep checking the rest.',
            },
            {
              id: 'R-FREEZE',
              priority: 20,
              enabled: true,
              text: 'If the payee is confirmed as a fraudster, then decline it as mule activity, freeze the account, and do not check any further rules.',
            },
          ],
        },
      })
    ),
    store
  );

  // seq 2: INTERNAL transfer held (capacity=1 -> HOLD, reserves 10000, A-1=40000, A-2 still 10000)
  const r2 = await handleDecideRaw(
    JSON.stringify({
      session_id: 'S-TEST',
      seq: 2,
      ts: '2026-12-10T22:05:00+06:00',
      received_at: '2026-12-10T22:05:00+06:00',
      type: 'TRANSFER',
      customer: BASE_CUSTOMER,
      account_id: 'A-1',
      amount: 10000,
      rail: 'INTERNAL',
      device_id: 'D-1',
      geo: 'Dhaka',
      counterparty: { account_id: 'A-2', bank: 'Byte City', name: 'Bob', first_seen: '2026-11-01' },
      memo: 'Urgent ক্যাশ please',
    }),
    store
  );
  assert.equal(r2.status, 200);
  assert.equal((r2.body as { decision: string }).decision, 'HOLD');
  assert.equal((r2.body as { balance_after: number }).balance_after, 40000);

  // seq 3: Second hold in same hour exceeds capacity=1 -> APPROVE with HOLD_CAPACITY_EXCEEDED
  const r3 = await handleDecideRaw(
    JSON.stringify({
      session_id: 'S-TEST',
      seq: 3,
      ts: '2026-12-10T22:10:00+06:00',
      received_at: '2026-12-10T22:10:00+06:00',
      type: 'TRANSFER',
      customer: BASE_CUSTOMER,
      account_id: 'A-1',
      amount: 5000,
      rail: 'NPSB',
      device_id: 'D-1',
      geo: 'Dhaka',
      counterparty: { account_id: 'X-99', bank: 'Other', name: 'Eve', first_seen: null },
      memo: 'URGENT',
    }),
    store
  );
  assert.equal(r3.status, 200);
  assert.equal((r3.body as { decision: string }).decision, 'APPROVE');
  assert.deepEqual((r3.body as { reason_codes: string[] }).reason_codes, ['HOLD_CAPACITY_EXCEEDED']);
  assert.deepEqual((r3.body as { matched_rules: string[] }).matched_rules, ['R-HOLD']);
  assert.equal((r3.body as { balance_after: number }).balance_after, 35000);

  // seq 4: ANALYST_VERDICT LEGIT on seq 2 -> credits A-2 (10000 + 10000 = 20000)
  await handleDecideRaw(
    JSON.stringify({
      session_id: 'S-TEST',
      seq: 4,
      ts: '2026-12-10T22:12:00+06:00',
      received_at: '2026-12-10T22:12:00+06:00',
      type: 'ANALYST_VERDICT',
      ref_seq: 2,
      verdict: 'LEGIT',
    }),
    store
  );

  // seq 5: ANALYST_VERDICT FRAUD on seq 3 -> marks X-99 as confirmed_fraud!
  await handleDecideRaw(
    JSON.stringify({
      session_id: 'S-TEST',
      seq: 5,
      ts: '2026-12-10T22:13:00+06:00',
      received_at: '2026-12-10T22:13:00+06:00',
      type: 'ANALYST_VERDICT',
      ref_seq: 3,
      verdict: 'FRAUD',
    }),
    store
  );

  // seq 6: Transfer to X-99 -> DECLINE + FREEZE A-1!
  const r6 = await handleDecideRaw(
    JSON.stringify({
      session_id: 'S-TEST',
      seq: 6,
      ts: '2026-12-10T22:15:00+06:00',
      received_at: '2026-12-10T22:15:00+06:00',
      type: 'TRANSFER',
      customer: BASE_CUSTOMER,
      account_id: 'A-1',
      amount: 1000,
      rail: 'NPSB',
      device_id: 'D-1',
      geo: 'Dhaka',
      counterparty: { account_id: 'X-99', bank: 'Other', name: 'Eve', first_seen: null },
    }),
    store
  );
  assert.equal((r6.body as { decision: string }).decision, 'DECLINE');
  assert.deepEqual((r6.body as { actions: unknown[] }).actions, [
    { type: 'FREEZE', account_id: 'A-1' },
  ]);

  // seq 7: SALARY_CREDIT into frozen account A-1 STILL CREDITS (35000 + 5000 = 40000)
  const r7 = await handleDecideRaw(
    JSON.stringify({
      session_id: 'S-TEST',
      seq: 7,
      ts: '2026-12-10T22:16:00+06:00',
      received_at: '2026-12-10T22:16:00+06:00',
      type: 'SALARY_CREDIT',
      customer: BASE_CUSTOMER,
      account_id: 'A-1',
      amount: 5000,
      source: 'ACME Corp',
    }),
    store
  );
  assert.equal((r7.body as { decision: string }).decision, 'APPROVE');
  assert.equal((r7.body as { balance_after: number }).balance_after, 40000);

  // seq 8: Subsequent money-out on A-1 declined at Step 2 ACCOUNT_FROZEN (no facts echoed)
  const r8 = await handleDecideRaw(
    JSON.stringify({
      session_id: 'S-TEST',
      seq: 8,
      ts: '2026-12-10T22:17:00+06:00',
      received_at: '2026-12-10T22:17:00+06:00',
      type: 'BILL_PAY',
      customer: BASE_CUSTOMER,
      account_id: 'A-1',
      amount: 500,
      biller_category: 'GAS',
    }),
    store
  );
  assert.equal((r8.body as { decision: string }).decision, 'DECLINE');
  assert.deepEqual((r8.body as { reason_codes: string[] }).reason_codes, ['ACCOUNT_FROZEN']);
  assert.equal((r8.body as { facts?: unknown }).facts, undefined);
});

test('Rush hour concurrency (30 shuffled requests)', async () => {
  const store = new MemorySessionStore();
  await handleDecideRaw(
    JSON.stringify({
      ...makeSessionStart({
        accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 30000 }],
      }),
    }),
    store
  );

  // Send seq 2..31 concurrently in reversed order
  const seqs = Array.from({ length: 30 }, (_, i) => i + 2).reverse();
  const responses = await Promise.all(
    seqs.map((seq) =>
      handleDecideRaw(
        JSON.stringify({
          session_id: 'S-TEST',
          seq,
          ts: `2026-12-10T22:${String(seq).padStart(2, '0')}:00+06:00`,
          received_at: `2026-12-10T22:${String(seq).padStart(2, '0')}:00+06:00`,
          type: 'BILL_PAY',
          customer: BASE_CUSTOMER,
          account_id: 'A-1',
          amount: 1000,
          biller_category: 'GAS',
        }),
        store
      )
    )
  );

  for (let i = 0; i < seqs.length; i++) {
    const seq = seqs[i];
    const body = responses[i].body as { decision: string; balance_after: number };
    assert.equal(body.decision, 'APPROVE');
    assert.equal(body.balance_after, 30000 - (seq - 1) * 1000);
  }
});

test('Rule compiler handles §1.7 patterns', async () => {
  const r1 = await compileRule({
    id: 'R-CARD',
    priority: 1,
    enabled: true,
    text: 'If the number of earlier card payments of the same card whose amount is at most 100 in the 10 minutes before this event is 3 or more and the amount is more than 5000, then decline it as card testing, and keep checking the rest.',
  });
  assert.equal(r1.then.decision, 'DECLINE');
  assert.equal(r1.then.reason, 'CARD_TESTING');
  assert.equal(r1.stop, false);

  const r2 = await compileRule({
    id: 'R-TYPE',
    priority: 2,
    enabled: true,
    text: 'If whether the payee is new equals the number 1, then hold it for the analysts with no fraud reason, and keep checking the rest.',
  });
  assert.deepEqual(r2.when, { fact: 'counterparty.is_new', op: 'eq', value: 1 });
  assert.equal(r2.then.reason, 'NONE');
});

test('LLM compiler retries on 429 and falls back to secondary model within 6s budget', async () => {
  const origFetch = globalThis.fetch;
  const origKey = process.env.GEMINI_API_KEY;
  const origModel = process.env.GEMINI_MODEL;
  const calledModels: string[] = [];

  process.env.GEMINI_API_KEY = 'test-key';
  process.env.GEMINI_MODEL = 'gemini-flash-lite-latest';

  globalThis.fetch = (async (url: string | URL | Request) => {
    const u = String(url);
    const m = /models\/([^:]+):generateContent/.exec(u);
    calledModels.push(m ? m[1] : u);
    if (calledModels.length === 1) {
      return new Response(JSON.stringify({ error: { code: 429 } }), { status: 429 });
    }
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    rules: [
                      {
                        id: 'R-429',
                        when: { fact: 'event.amount', op: 'gt', value: 1000 },
                        then: { decision: 'HOLD', reason: 'CARD_TESTING', freeze: false },
                        stop: false,
                      },
                    ],
                  }),
                },
              ],
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    const t0 = Date.now();
    const compiled = await compileRule({
      id: 'R-429',
      priority: 1,
      enabled: true,
      text: 'If the amount is more than 1000 Taka, then hold it for the analysts as card testing, and keep checking the rest.',
    });
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 6000, `Expected <6000ms, got ${elapsed}ms`);
    assert.equal(calledModels.length, 2);
    assert.equal(calledModels[0], 'gemini-flash-lite-latest');
    assert.equal(calledModels[1], 'gemini-3.5-flash-lite');
    assert.deepEqual(compiled.when, { fact: 'event.amount', op: 'gt', value: 1000 });
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = origKey;
    if (origModel === undefined) delete process.env.GEMINI_MODEL;
    else process.env.GEMINI_MODEL = origModel;
  }
});
