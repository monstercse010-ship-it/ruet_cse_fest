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
  const sid = 'S-RUSH-' + Date.now();
  const cust = {
    id: 'C-1',
    segment: 'SALARIED',
    age_band: '26-35',
    avg_monthly_out: 30000,
    home_geo: 'Dhaka',
    account_age_days: 500,
    last_active_days: 1,
  };

  const s1 = await post(
    JSON.stringify({
      session_id: sid,
      seq: 1,
      ts: '2026-12-10T22:00:00+06:00',
      received_at: '2026-12-10T22:00:00+06:00',
      type: 'SESSION_START',
      config: {
        night_start: '2026-12-10T22:00:00+06:00',
        night_end: '2026-12-11T04:00:00+06:00',
        hold_capacity_per_hour: 5,
        gap_timeout_ms: 1500,
        accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 30000 }],
        rules: {
          version: 'R-1',
          default: { decision: 'APPROVE', reason: 'NONE' },
          rules: [],
        },
      },
    })
  );
  assert.equal(s1.status, 200);

  // Send 30 concurrent requests (seq 2..31) in shuffled order
  const seqs = Array.from({ length: 30 }, (_, i) => i + 2).sort(() => Math.random() - 0.5);
  const t0 = Date.now();
  const results = await Promise.all(
    seqs.map((seq) =>
      post(
        JSON.stringify({
          session_id: sid,
          seq,
          ts: `2026-12-10T22:${String(seq).padStart(2, '0')}:00+06:00`,
          received_at: `2026-12-10T22:${String(seq).padStart(2, '0')}:00+06:00`,
          type: 'BILL_PAY',
          customer: cust,
          account_id: 'A-1',
          amount: 1000,
          biller_category: 'ELECTRICITY',
        })
      )
    )
  );
  const wallMs = Date.now() - t0;
  const maxReqMs = Math.max(...results.map((r) => r.ms));
  console.log(`30 concurrent rush-hour requests finished in wall=${wallMs}ms, maxSingle=${maxReqMs}ms`);

  for (let i = 0; i < seqs.length; i++) {
    const seq = seqs[i];
    const r = results[i];
    assert.equal(r.status, 200, `seq ${seq} status`);
    assert.equal(r.body.decision, 'APPROVE');
    assert.equal(r.body.balance_after, 30000 - (seq - 1) * 1000);
  }
  assert.ok(maxReqMs < 8000, `Expected max request < 8000ms, got ${maxReqMs}ms`);

  if (process.env.DATABASE_URL) {
    const pool = new pg.Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: { rejectUnauthorized: false },
    });
    await pool.query('DELETE FROM night_events WHERE session_id = $1', [sid]);
    await pool.query('DELETE FROM night_sessions WHERE session_id = $1', [sid]);
    await pool.end();
  }
  console.log('LIVE RUSH HOUR TEST PASSED 100%!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
