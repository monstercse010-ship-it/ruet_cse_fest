import assert from 'node:assert/strict';
import { handleDecideRaw } from '../src/handler.js';
import { MemorySessionStore } from '../src/store.js';

const night0 = {
  night: 'P-03',
  path: 'main',
  waves: [{ kind: 'ooo', order: [4, 3] }],
  deliveries: [
    {
      wave: 'seq',
      event: {
        session_id: 'S-014',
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
      status: 200,
      body: { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] },
    },
    {
      wave: 'seq',
      event: {
        session_id: 'S-014',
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
      status: 200,
      body: { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] },
    },
    {
      wave: 'ooo',
      block: 0,
      event: {
        session_id: 'S-014',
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
      status: 200,
      body: { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] },
    },
    {
      wave: 'ooo',
      block: 0,
      event: {
        session_id: 'S-014',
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
      status: 200,
      body: { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] },
    },
    {
      wave: 'seq',
      event: {
        session_id: 'S-014',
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
      status: 200,
      body: { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] },
    },
    {
      wave: 'seq',
      event: {
        session_id: 'S-014',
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
      status: 200,
      body: {
        decision: 'HOLD',
        reason_codes: ['ACCOUNT_TAKEOVER'],
        matched_rules: ['R-ATO-03'],
        actions: [],
        balance_after: 65000,
        facts: {
          'f.mins_since_sim_swap': 15,
          'counterparty.is_new': true,
          'f.out_count_10m': 0,
          'f.failed_logins_45m': 2,
        },
      },
    },
    {
      wave: 'seq',
      event: {
        session_id: 'S-014',
        seq: 7,
        received_at: '2026-12-10T23:30:00+06:00',
        ts: '2026-12-10T23:30:00+06:00',
        type: 'SESSION_END',
      },
      status: 200,
      body: { decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] },
    },
  ],
};

async function runNight0() {
  const store = new MemorySessionStore();
  const d = night0.deliveries;

  const checkDelivery = async (idx: number) => {
    const item = d[idx];
    const res = await handleDecideRaw(JSON.stringify(item.event), store);
    assert.equal(res.status, item.status, `seq ${item.event.seq} status`);
    const actual = res.body as Record<string, unknown>;
    const expected = item.body as Record<string, unknown>;
    for (const key of Object.keys(expected)) {
      assert.deepEqual(actual[key], expected[key], `seq ${item.event.seq} field ${key}`);
    }
    if ('explanation' in expected) {
      assert.equal(typeof actual.explanation, 'string');
    }
  };

  // seq 1, 2 sequentially
  await checkDelivery(0);
  await checkDelivery(1);

  // OOO wave: seq 4 sent first, seq 3 sent 60ms later concurrently!
  const p4 = checkDelivery(3);
  await new Promise((r) => setTimeout(r, 60));
  const p3 = checkDelivery(2);
  await Promise.all([p4, p3]);

  // seq 5, 6, 7 sequentially
  await checkDelivery(4);
  await checkDelivery(5);
  await checkDelivery(6);

  console.log('Night 0 (P-03) PASSED 100%!');
}

runNight0().catch((err) => {
  console.error(err);
  process.exit(1);
});
