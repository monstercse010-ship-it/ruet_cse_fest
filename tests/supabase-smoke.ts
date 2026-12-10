import assert from 'node:assert/strict';
import pg from 'pg';
import { compileRule } from '../src/compiler.js';
import { handleDecideRaw } from '../src/handler.js';
import { PostgresSessionStore } from '../src/store.js';

async function main() {
  const dbUrl = process.env.DATABASE_URL;
  assert.ok(dbUrl, 'DATABASE_URL must be set');

  const pool = new pg.Pool({ connectionString: dbUrl, ssl: { rejectUnauthorized: false } });
  const sid = `S-SMOKE-${Date.now()}`;
  const store = new PostgresSessionStore(dbUrl);

  const events = [
    {
      session_id: sid,
      seq: 1,
      received_at: '2026-12-10T22:30:00+06:00',
      ts: '2026-12-10T22:30:00+06:00',
      type: 'SESSION_START',
      config: {
        night_start: '2026-12-10T22:30:00+06:00',
        night_end: '2026-12-11T04:00:00+06:00',
        hold_capacity_per_hour: 5,
        gap_timeout_ms: 1500,
        accounts: [{ account_id: 'A-113', customer_id: 'C-113', balance: 80000 }],
        rules: {
          version: 'R-1',
          default: { decision: 'APPROVE', reason: 'NONE' },
          rules: [
            {
              id: 'R-ATO-02',
              priority: 10,
              enabled: true,
              text: "If the customer's SIM was swapped 60 minutes ago or less, and it's a transfer to a payee they have never paid before, and on top of both of those either the amount is 50000 Taka or more or the account has already sent 1 or more outgoing payments (transfers, MFS cash-outs, card payments or bill payments) in the 10 minutes before this one, then decline it as an account takeover, freeze the account, and don't check any further rules.",
            },
          ],
        },
      },
    },
    {
      session_id: sid,
      seq: 2,
      received_at: '2026-12-10T22:40:02+06:00',
      ts: '2026-12-10T22:40:00+06:00',
      type: 'LOGIN',
      customer: {
        id: 'C-113',
        segment: 'SALARIED',
        age_band: '26-35',
        avg_monthly_out: 30000,
        home_geo: 'Rajshahi',
        account_age_days: 1460,
        last_active_days: 1,
      },
      device_id: 'D-ff02',
      geo: 'Dhaka',
      success: false,
    },
    {
      session_id: sid,
      seq: 3,
      received_at: '2026-12-10T23:06:10+06:00',
      ts: '2026-12-10T23:03:00+06:00',
      type: 'LOGIN',
      customer: {
        id: 'C-113',
        segment: 'SALARIED',
        age_band: '26-35',
        avg_monthly_out: 30000,
        home_geo: 'Rajshahi',
        account_age_days: 1460,
        last_active_days: 1,
      },
      device_id: 'D-ff02',
      geo: 'Dhaka',
      success: false,
    },
    {
      session_id: sid,
      seq: 4,
      received_at: '2026-12-10T23:05:04+06:00',
      ts: '2026-12-10T23:05:00+06:00',
      type: 'SIM_SWAP',
      customer: {
        id: 'C-113',
        segment: 'SALARIED',
        age_band: '26-35',
        avg_monthly_out: 30000,
        home_geo: 'Rajshahi',
        account_age_days: 1460,
        last_active_days: 1,
      },
    },
    {
      session_id: sid,
      seq: 5,
      received_at: '2026-12-10T23:10:00+06:00',
      ts: '2026-12-10T23:10:00+06:00',
      type: 'RULES_UPDATE',
      rules: {
        version: 'R-2',
        default: { decision: 'APPROVE', reason: 'NONE' },
        rules: [
          {
            id: 'R-ATO-02',
            priority: 10,
            enabled: true,
            text: "Decline it as an account takeover and freeze the account when three things come together: the customer's latest SIM swap was 60 minutes ago or less, it's a transfer to a payee this customer has never paid before, and either the amount is at least 50000 Taka or this account already made at least 1 outgoing payment (a transfer, MFS cash-out, card payment or bill payment) in the 10 minutes before this one. Once that matches, don't check any further rules.",
          },
          {
            id: 'R-ATO-03',
            priority: 20,
            enabled: true,
            text: 'If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest.',
          },
        ],
      },
    },
    {
      session_id: sid,
      seq: 6,
      received_at: '2026-12-10T23:20:03+06:00',
      ts: '2026-12-10T23:20:00+06:00',
      type: 'TRANSFER',
      customer: {
        id: 'C-113',
        segment: 'SALARIED',
        age_band: '26-35',
        avg_monthly_out: 30000,
        home_geo: 'Rajshahi',
        account_age_days: 1460,
        last_active_days: 1,
      },
      account_id: 'A-113',
      rail: 'NPSB',
      device_id: 'D-ff02',
      geo: 'Dhaka',
      counterparty: {
        account_id: 'X-771',
        bank: 'Eastern Bank',
        name: 'Rakib Traders',
        first_seen: null,
      },
      amount: 15000,
      memo: 'invest bonus',
    },
    {
      session_id: sid,
      seq: 7,
      received_at: '2026-12-10T23:30:00+06:00',
      ts: '2026-12-10T23:30:00+06:00',
      type: 'SESSION_END',
    },
  ];

  const r1 = await handleDecideRaw(JSON.stringify(events[0]), store);
  assert.equal(r1.status, 200);
  const r2 = await handleDecideRaw(JSON.stringify(events[1]), store);
  assert.equal(r2.status, 200);

  // OOO wave: seq 4 first, seq 3 after 80ms
  const p4 = handleDecideRaw(JSON.stringify(events[3]), store);
  await new Promise((r) => setTimeout(r, 80));
  const p3 = handleDecideRaw(JSON.stringify(events[2]), store);
  const [r4, r3] = await Promise.all([p4, p3]);
  assert.equal(r4.status, 200);
  assert.equal(r3.status, 200);

  const r5 = await handleDecideRaw(JSON.stringify(events[4]), store);
  assert.equal(r5.status, 200);
  const r6 = await handleDecideRaw(JSON.stringify(events[5]), store);
  assert.equal(r6.status, 200);
  const body6 = r6.body as Record<string, unknown>;
  assert.equal(body6.decision, 'HOLD');
  assert.deepEqual(body6.reason_codes, ['ACCOUNT_TAKEOVER']);
  assert.deepEqual(body6.matched_rules, ['R-ATO-03']);
  assert.equal(body6.balance_after, 65000);
  assert.deepEqual(body6.facts, {
    'f.mins_since_sim_swap': 15,
    'counterparty.is_new': true,
    'f.out_count_10m': 0,
    'f.failed_logins_45m': 2,
  });

  const r7 = await handleDecideRaw(JSON.stringify(events[6]), store);
  assert.equal(r7.status, 200);

  // Test LLM fallback rule compilation
  const llmRule = await compileRule({
    id: 'R-LLM',
    priority: 1,
    enabled: true,
    text: 'Hold it for the analysts as card testing whenever the merchant sells something in the "ELECTRONICS" category and the card was used online, and keep checking the rest.',
  });
  console.log('Compiled LLM rule:', JSON.stringify(llmRule));
  assert.equal(llmRule.then.decision, 'HOLD');
  assert.equal(llmRule.then.reason, 'CARD_TESTING');
  assert.equal(llmRule.stop, false);

  await pool.query('DELETE FROM night_events WHERE session_id = $1', [sid]);
  await pool.query('DELETE FROM night_sessions WHERE session_id = $1', [sid]);
  await pool.end();
  console.log('Supabase Postgres + Gemini smoke test PASSED 100%!');
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
