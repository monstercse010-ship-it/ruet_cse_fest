import assert from 'node:assert/strict';
import pg from 'pg';

const BASE = process.env.NIGHT_WATCH_URL || 'https://night-watch-ruet.vercel.app';

async function post(body: string) {
  const t0 = Date.now();
  const r = await fetch(BASE + '/decide', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  });
  const text = await r.text();
  return { status: r.status, body: JSON.parse(text) as Record<string, unknown>, ms: Date.now() - t0 };
}

async function main() {
  const sid = 'S-LIVE-' + Date.now();

  // 1. Health
  const hr = await fetch(BASE + '/health');
  assert.equal(hr.status, 200);
  assert.deepEqual(await hr.json(), { status: 'ok' });
  console.log('GET /health OK');

  // 2. Malformed JSON -> 400
  const bad = await post('{bad');
  assert.equal(bad.status, 400);
  assert.deepEqual(bad.body, { error: 'MALFORMED_JSON' });

  // 3. Full Night 0 flow with OOO wave [4, 3]
  const ev1 = {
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
  };
  const r1 = await post(JSON.stringify(ev1));
  assert.equal(r1.status, 200);
  console.log('seq 1:', r1.ms + 'ms', r1.body);

  const cust = {
    id: 'C-113',
    segment: 'SALARIED',
    age_band: '26-35',
    avg_monthly_out: 30000,
    home_geo: 'Rajshahi',
    account_age_days: 1460,
    last_active_days: 1,
  };
  const r2 = await post(
    JSON.stringify({
      session_id: sid,
      seq: 2,
      received_at: '2026-12-10T22:40:02+06:00',
      ts: '2026-12-10T22:40:00+06:00',
      type: 'LOGIN',
      customer: cust,
      device_id: 'D-ff02',
      geo: 'Dhaka',
      success: false,
    })
  );
  assert.equal(r2.status, 200);
  console.log('seq 2:', r2.ms + 'ms');

  const p4 = post(
    JSON.stringify({
      session_id: sid,
      seq: 4,
      received_at: '2026-12-10T23:05:04+06:00',
      ts: '2026-12-10T23:05:00+06:00',
      type: 'SIM_SWAP',
      customer: cust,
    })
  );
  await new Promise((r) => setTimeout(r, 80));
  const p3 = post(
    JSON.stringify({
      session_id: sid,
      seq: 3,
      received_at: '2026-12-10T23:06:10+06:00',
      ts: '2026-12-10T23:03:00+06:00',
      type: 'LOGIN',
      customer: cust,
      device_id: 'D-ff02',
      geo: 'Dhaka',
      success: false,
    })
  );
  const [r4, r3] = await Promise.all([p4, p3]);
  assert.equal(r4.status, 200);
  assert.equal(r3.status, 200);
  console.log('OOO wave seq 4 and 3:', r4.ms + 'ms,', r3.ms + 'ms');

  const r5 = await post(
    JSON.stringify({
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
    })
  );
  assert.equal(r5.status, 200);
  console.log('seq 5:', r5.ms + 'ms');

  const r6 = await post(
    JSON.stringify({
      session_id: sid,
      seq: 6,
      received_at: '2026-12-10T23:20:03+06:00',
      ts: '2026-12-10T23:20:00+06:00',
      type: 'TRANSFER',
      customer: cust,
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
    })
  );
  assert.equal(r6.status, 200);
  assert.equal(r6.body.decision, 'HOLD');
  assert.deepEqual(r6.body.reason_codes, ['ACCOUNT_TAKEOVER']);
  assert.deepEqual(r6.body.matched_rules, ['R-ATO-03']);
  assert.equal(r6.body.balance_after, 65000);
  assert.deepEqual(r6.body.facts, {
    'f.mins_since_sim_swap': 15,
    'counterparty.is_new': true,
    'f.out_count_10m': 0,
    'f.failed_logins_45m': 2,
  });
  console.log('seq 6:', r6.ms + 'ms', r6.body);

  const r7 = await post(
    JSON.stringify({
      session_id: sid,
      seq: 7,
      received_at: '2026-12-10T23:30:00+06:00',
      ts: '2026-12-10T23:30:00+06:00',
      type: 'SESSION_END',
    })
  );
  assert.equal(r7.status, 200);
  console.log('seq 7:', r7.ms + 'ms');

  // Duplicate seq 6 -> exact same response
  const r6dup = await post(
    JSON.stringify({
      session_id: sid,
      seq: 6,
      received_at: '2026-12-10T23:20:03+06:00',
      ts: '2026-12-10T23:20:00+06:00',
      type: 'TRANSFER',
      customer: cust,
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
    })
  );
  assert.deepEqual(r6dup.body, r6.body);
  console.log('Duplicate seq 6:', r6dup.ms + 'ms');

  // Cleanup live test session if DATABASE_URL is provided
  if (process.env.DATABASE_URL) {
    const pool = new pg.Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: { rejectUnauthorized: false },
    });
    await pool.query('DELETE FROM night_events WHERE session_id = $1', [sid]);
    await pool.query('DELETE FROM night_sessions WHERE session_id = $1', [sid]);
    await pool.end();
  }
  console.log('LIVE VERCEL + SUPABASE E2E TEST PASSED 100%!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
