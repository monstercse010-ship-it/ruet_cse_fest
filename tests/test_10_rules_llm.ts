import assert from 'node:assert/strict';
import { compileRuleset } from '../src/compiler.js';
import type { RawRuleset } from '../src/types.js';

export const TEN_RULES: RawRuleset = {
  version: 'R-NEW-10',
  default: { decision: 'APPROVE', reason: 'NONE' },
  rules: [
    {
      id: 'R-NEW-01',
      priority: 10,
      enabled: true,
      text: 'If it is not the case that both whether geo is exactly home_geo equals true and the amount is less than 20000 Taka, then hold it for the analysts as an account takeover, and keep checking the rest.',
    },
    {
      id: 'R-NEW-02',
      priority: 20,
      enabled: true,
      text: 'Decline it as mule activity and freeze the account when all of these: the number of different accounts that sent transfers to the same payee account in the 60 minutes before this event (current event also counts) is 3 or more, and either the payee is confirmed as a fraudster or the available balance just before this event is 100000 Taka or more. Once that matches, don\'t check any further rules.',
    },
    {
      id: 'R-NEW-03',
      priority: 30,
      enabled: true,
      text: 'If the memo is missing or null and the transfer rail is sent by RTGS, then hold it for the analysts with no fraud reason, and keep checking the rest.',
    },
    {
      id: 'R-NEW-04',
      priority: 40,
      enabled: true,
      text: 'If the memo contains any of these, ignoring case: "জরুরি", "ক্যাশ", "লটারি" and the customer is an elderly customer, then hold it for the analysts as a social engineering scam, and keep checking the rest.',
    },
    {
      id: 'R-NEW-05',
      priority: 50,
      enabled: true,
      text: 'If the merchant\'s category is one of: "CRYPTO", "GAMBLING", then decline it as card testing, and don\'t check any further rules.',
    },
    {
      id: 'R-NEW-06',
      priority: 60,
      enabled: true,
      text: 'If the merchant\'s country is none of these: "BD" and how the card was used is ONLINE, then hold it for the analysts as card testing, and keep checking the rest.',
    },
    {
      id: 'R-NEW-07',
      priority: 70,
      enabled: true,
      text: 'If the amount equals the string "7000", then decline it as card testing, and keep checking the rest.',
    },
    {
      id: 'R-NEW-08',
      priority: 80,
      enabled: true,
      text: 'If the customer\'s internal risk score is more than 80, then hold it for the analysts as dormant reactivation, and keep checking the rest.',
    },
    {
      id: 'R-NEW-09',
      priority: 90,
      enabled: true,
      text: 'If full minutes passed since the customer last added this payee as a beneficiary is 15 or less, and floor(amount * 100 / max(1, avg_monthly_out)) is 200 or more, and the Dhaka hour is no more than 5, then decline it as dormant reactivation, freeze the account, and don\'t check any further rules.',
    },
    {
      id: 'R-NEW-10',
      priority: 100,
      enabled: true,
      text: 'If the number of earlier card payments of the same card whose amount is at most 100 in the 10 minutes before this event is at least 3 and the largest amount among card payments of the same card in the 120 minutes before this event (current event also counts) is more than 5000, then decline it as card testing, freeze the account, and don\'t check any further rules.',
    },
  ],
};

const EXPECTED_RULES = [
  {
    id: 'R-NEW-01',
    when: {
      not: {
        all: [
          { fact: 'txn.geo_is_home', op: 'eq', value: true },
          { fact: 'event.amount', op: 'lt', value: 20000 },
        ],
      },
    },
    then: { decision: 'HOLD', reason: 'ACCOUNT_TAKEOVER' },
    stop: false,
  },
  {
    id: 'R-NEW-02',
    when: {
      all: [
        { fact: 'f.senders_to_cp_60m', op: 'gte', value: 3 },
        {
          any: [
            { fact: 'counterparty.confirmed_fraud', op: 'eq', value: true },
            { fact: 'account.balance', op: 'gte', value: 100000 },
          ],
        },
      ],
    },
    then: { decision: 'DECLINE', reason: 'MULE_ACTIVITY', freeze: true },
    stop: true,
  },
  {
    id: 'R-NEW-03',
    when: {
      all: [
        { fact: 'event.memo', op: 'is_missing' },
        { fact: 'event.rail', op: 'eq', value: 'RTGS' },
      ],
    },
    then: { decision: 'HOLD', reason: 'NONE' },
    stop: false,
  },
  {
    id: 'R-NEW-04',
    when: {
      all: [
        { fact: 'event.memo', op: 'contains_any', value: ['জরুরি', 'ক্যাশ', 'লটারি'] },
        { fact: 'event.customer.segment', op: 'eq', value: 'ELDERLY' },
      ],
    },
    then: { decision: 'HOLD', reason: 'SOCIAL_ENGINEERING_SCAM' },
    stop: false,
  },
  {
    id: 'R-NEW-05',
    when: { fact: 'event.merchant.category', op: 'in', value: ['CRYPTO', 'GAMBLING'] },
    then: { decision: 'DECLINE', reason: 'CARD_TESTING' },
    stop: true,
  },
  {
    id: 'R-NEW-06',
    when: {
      all: [
        { fact: 'event.merchant.country', op: 'not_in', value: ['BD'] },
        { fact: 'event.entry_mode', op: 'eq', value: 'ONLINE' },
      ],
    },
    then: { decision: 'HOLD', reason: 'CARD_TESTING' },
    stop: false,
  },
  {
    id: 'R-NEW-07',
    when: { fact: 'event.amount', op: 'eq', value: '7000' },
    then: { decision: 'DECLINE', reason: 'CARD_TESTING' },
    stop: false,
  },
  {
    id: 'R-NEW-08',
    when: { op: 'gt', value: 80 },
    then: { decision: 'HOLD', reason: 'DORMANT_REACTIVATION' },
    stop: false,
  },
  {
    id: 'R-NEW-09',
    when: {
      all: [
        { fact: 'counterparty.mins_since_beneficiary_add', op: 'lte', value: 15 },
        { fact: 'txn.amount_pct_of_monthly_avg', op: 'gte', value: 200 },
        { fact: 'txn.hour', op: 'lte', value: 5 },
      ],
    },
    then: { decision: 'DECLINE', reason: 'DORMANT_REACTIVATION', freeze: true },
    stop: true,
  },
  {
    id: 'R-NEW-10',
    when: {
      all: [
        { fact: 'f.small_card_10m', op: 'gte', value: 3 },
        { fact: 'f.card_max_120m', op: 'gt', value: 5000 },
      ],
    },
    then: { decision: 'DECLINE', reason: 'CARD_TESTING', freeze: true },
    stop: true,
  },
];

function stripValueOnMissing(cond: unknown): unknown {
  if (!cond || typeof cond !== 'object') return cond;
  const c = cond as Record<string, unknown>;
  if (c.op === 'is_missing') return { fact: c.fact, op: 'is_missing' };
  if (Array.isArray(c.all)) return { all: c.all.map(stripValueOnMissing) };
  if (Array.isArray(c.any)) return { any: c.any.map(stripValueOnMissing) };
  if (c.not) return { not: stripValueOnMissing(c.not) };
  return c;
}

async function main() {
  assert.ok(process.env.GEMINI_API_KEY, 'GEMINI_API_KEY must be set to verify real LLM compilation');
  const t0 = Date.now();
  const compiled = await compileRuleset(TEN_RULES);
  console.log(`Compiled 10 NEW rules via Gemini in ${Date.now() - t0}ms`);

  let failures = 0;
  for (let i = 0; i < compiled.rules.length; i++) {
    const got = compiled.rules[i];
    const exp = EXPECTED_RULES[i];
    console.log(`\n[${got.id}]`);
    console.log('  GOT:', JSON.stringify({ when: got.when, then: got.then, stop: got.stop }));
    console.log('  EXP:', JSON.stringify({ when: exp.when, then: exp.then, stop: exp.stop }));

    try {
      assert.deepEqual(got.then, exp.then, `${got.id} then mismatch`);
      assert.equal(got.stop, exp.stop, `${got.id} stop mismatch`);
      if (got.id === 'R-NEW-08') {
        const w = got.when as { fact: string; op: string; value: number };
        assert.ok(w.fact.startsWith('unknown.'), `${got.id} expected unknown.* fact, got ${w.fact}`);
        assert.equal(w.op, 'gt');
        assert.equal(w.value, 80);
      } else {
        assert.deepEqual(stripValueOnMissing(got.when), exp.when, `${got.id} when mismatch`);
      }
      console.log('  PASS');
    } catch (e) {
      failures++;
      console.log('  FAIL:', (e as Error).message);
    }
  }
  if (failures > 0) process.exit(1);
  console.log('\nALL 10 NEW RULES MATCHED EXPECTED AST 100%!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
