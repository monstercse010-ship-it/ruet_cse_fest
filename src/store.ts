import pg from 'pg';
import { compileRuleset } from './compiler.js';
import { processValidatedEvent } from './engine.js';
import type {
  BankEvent,
  CompiledRuleset,
  DecisionResponse,
  ErrorResponse,
  SessionState,
  StoredResult,
} from './types.js';
import { ValidationError, canonicalJson, validateEventAgainstSession } from './validation.js';

const { Pool } = pg;

export interface StoreResponse {
  status: number;
  body: DecisionResponse | ErrorResponse;
}

export interface SessionStore {
  handleEvent(event: BankEvent, tsMs: number): Promise<StoreResponse>;
}

const ACK_BODY: DecisionResponse = {
  decision: 'ACK',
  reason_codes: ['NONE'],
  matched_rules: [],
  actions: [],
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildInitialState(
  event: BankEvent,
  compiledRuleset: CompiledRuleset
): SessionState {
  const cfg = event.config!;
  const accounts: SessionState['accounts'] = {};
  for (const acc of cfg.accounts) {
    accounts[acc.account_id] = {
      account_id: acc.account_id,
      customer_id: acc.customer_id,
      balance: acc.balance,
      frozen: false,
    };
  }
  return {
    session_id: event.session_id,
    config: {
      night_start: cfg.night_start,
      night_end: cfg.night_end,
      hold_capacity_per_hour: cfg.hold_capacity_per_hour,
      gap_timeout_ms: cfg.gap_timeout_ms,
    },
    next_expected_seq: 2,
    gap_wait_seq: null,
    gap_wait_until_ms: null,
    waiting_seqs: [],
    ruleset: compiledRuleset,
    accounts,
    holds_by_hour: {},
    open_holds: {},
    confirmed_fraud_payees: {},
    history: [],
    responses: {},
  };
}

async function applySeqEvent(
  event: BankEvent,
  tsMs: number,
  state: SessionState
): Promise<StoreResponse> {
  if (event.type === 'RULES_UPDATE') {
    try {
      const compiled = await compileRuleset(event.rules!);
      state.ruleset = compiled;
      state.history.push({ seq: event.seq, tsMs, event });
      return { status: 200, body: ACK_BODY };
    } catch {
      return { status: 422, body: { error: 'COMPILATION_FAILED' } };
    }
  }

  const body = processValidatedEvent(event, tsMs, state);
  return { status: 200, body };
}

function advancePastMissingSeqs(state: SessionState): void {
  const waitingSet = new Set(state.waiting_seqs);
  const maxWait = state.waiting_seqs.length > 0 ? Math.min(...state.waiting_seqs) : state.next_expected_seq;
  while (state.next_expected_seq < maxWait && !waitingSet.has(state.next_expected_seq)) {
    state.next_expected_seq++;
  }
}

/**
 * In-memory session store with async per-session mutex (for local testing).
 */
export class MemorySessionStore implements SessionStore {
  private sessions = new Map<string, SessionState>();
  private locks = new Map<string, Promise<void>>();

  private async withSessionLock<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(sessionId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((res) => {
      release = res;
    });
    this.locks.set(sessionId, prev.then(() => next));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  async handleEvent(event: BankEvent, tsMs: number): Promise<StoreResponse> {
    const payloadCanonical = canonicalJson(event);

    if (event.type === 'SESSION_START') {
      let compilationFailed = false;
      let compiledRuleset: CompiledRuleset;
      try {
        compiledRuleset = await compileRuleset(event.config!.rules);
      } catch {
        compilationFailed = true;
        compiledRuleset = {
          version: event.config!.rules.version,
          default: {
            decision: event.config!.rules.default.decision,
            reason: event.config!.rules.default.reason,
          },
          rules: [],
        };
      }

      return this.withSessionLock(event.session_id, async () => {
        const existing = this.sessions.get(event.session_id);
        if (existing) {
          const prev = existing.responses[event.seq];
          if (prev) {
            if (prev.payloadCanonical === payloadCanonical) {
              return { status: prev.status, body: prev.body };
            }
            return { status: 409, body: { error: 'PAYLOAD_MISMATCH' } };
          }
          return { status: 409, body: { error: 'STALE_SEQ' } };
        }

        const state = buildInitialState(event, compiledRuleset);
        const resp: StoreResponse = compilationFailed
          ? { status: 422, body: { error: 'COMPILATION_FAILED' } }
          : { status: 200, body: ACK_BODY };
        state.responses[event.seq] = { ...resp, payloadCanonical };
        state.history.push({ seq: event.seq, tsMs, event });
        this.sessions.set(event.session_id, state);
        return resp;
      });
    }

    // Non-SESSION_START
    while (true) {
      let waitMs = 0;

      const result = await this.withSessionLock<StoreResponse | null>(
        event.session_id,
        async () => {
          const state = this.sessions.get(event.session_id);
          if (!state) {
            throw new ValidationError(400, 'UNKNOWN_SESSION');
          }

          // Duplicate / Payload mismatch
          const existingResp = state.responses[event.seq];
          if (existingResp) {
            if (existingResp.payloadCanonical === payloadCanonical) {
              return { status: existingResp.status, body: existingResp.body };
            }
            return { status: 409, body: { error: 'PAYLOAD_MISMATCH' } };
          }

          // Validate against session accounts (400 does not consume seq)
          validateEventAgainstSession(event, state);

          // Stale seq
          if (event.seq < state.next_expected_seq) {
            return { status: 409, body: { error: 'STALE_SEQ' } };
          }

          const nowMs = Date.now();

          if (event.seq > state.next_expected_seq) {
            if (!state.waiting_seqs.includes(event.seq)) {
              state.waiting_seqs.push(event.seq);
            }
            if (state.gap_wait_seq !== state.next_expected_seq || state.gap_wait_until_ms === null) {
              state.gap_wait_seq = state.next_expected_seq;
              state.gap_wait_until_ms = nowMs + state.config.gap_timeout_ms;
            }

            if (nowMs >= state.gap_wait_until_ms) {
              advancePastMissingSeqs(state);
              if (event.seq > state.next_expected_seq) {
                state.gap_wait_seq = state.next_expected_seq;
                state.gap_wait_until_ms = nowMs + state.config.gap_timeout_ms;
                waitMs = 25;
                return null;
              }
            } else {
              waitMs = Math.min(35, Math.max(5, state.gap_wait_until_ms - nowMs));
              return null;
            }
          }

          // event.seq === state.next_expected_seq
          state.waiting_seqs = state.waiting_seqs.filter((s) => s !== event.seq);
          const resp = await applySeqEvent(event, tsMs, state);
          state.responses[event.seq] = { ...resp, payloadCanonical };
          state.next_expected_seq = event.seq + 1;

          if (state.waiting_seqs.some((s) => s > state.next_expected_seq)) {
            state.gap_wait_seq = state.next_expected_seq;
            state.gap_wait_until_ms = nowMs + state.config.gap_timeout_ms;
          } else {
            state.gap_wait_seq = null;
            state.gap_wait_until_ms = null;
          }

          return resp;
        }
      );

      if (result !== null) {
        return result;
      }
      await sleep(waitMs);
    }
  }
}

declare global {
  var __nightWatchPgPool: pg.Pool | undefined;
  var __nightWatchSchemaReady: Promise<void> | undefined;
}

function getPool(connectionString: string): pg.Pool {
  if (!globalThis.__nightWatchPgPool) {
    const isLocal =
      connectionString.includes('localhost') || connectionString.includes('127.0.0.1');
    globalThis.__nightWatchPgPool = new Pool({
      connectionString,
      max: 3,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 5000,
      ssl: isLocal ? false : { rejectUnauthorized: false },
    });
  }
  return globalThis.__nightWatchPgPool;
}

async function ensureSchema(pool: pg.Pool): Promise<void> {
  if (!globalThis.__nightWatchSchemaReady) {
    globalThis.__nightWatchSchemaReady = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS night_sessions (
          session_id TEXT PRIMARY KEY,
          next_expected_seq INTEGER NOT NULL,
          gap_wait_seq INTEGER NULL,
          gap_wait_until_ms BIGINT NULL,
          waiting_seqs JSONB NOT NULL DEFAULT '[]'::jsonb,
          state JSONB NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS night_events (
          session_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          payload_canonical TEXT NOT NULL,
          status INTEGER NOT NULL,
          body JSONB NOT NULL,
          PRIMARY KEY (session_id, seq)
        );
      `);
    })().catch((err) => {
      globalThis.__nightWatchSchemaReady = undefined;
      throw err;
    });
  }
  return globalThis.__nightWatchSchemaReady;
}

/**
 * Supabase / PostgreSQL-backed session store safe across concurrent Vercel invocations.
 */
export class PostgresSessionStore implements SessionStore {
  private pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = getPool(connectionString);
  }

  async handleEvent(event: BankEvent, tsMs: number): Promise<StoreResponse> {
    await ensureSchema(this.pool);
    const payloadCanonical = canonicalJson(event);

    if (event.type === 'SESSION_START') {
      let compilationFailed = false;
      let compiledRuleset: CompiledRuleset;
      try {
        compiledRuleset = await compileRuleset(event.config!.rules);
      } catch {
        compilationFailed = true;
        compiledRuleset = {
          version: event.config!.rules.version,
          default: {
            decision: event.config!.rules.default.decision,
            reason: event.config!.rules.default.reason,
          },
          rules: [],
        };
      }

      const state = buildInitialState(event, compiledRuleset);
      const resp: StoreResponse = compilationFailed
        ? { status: 422, body: { error: 'COMPILATION_FAILED' } }
        : { status: 200, body: ACK_BODY };
      state.history.push({ seq: event.seq, tsMs, event });

      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        const ins = await client.query(
          `INSERT INTO night_sessions (session_id, next_expected_seq, gap_wait_seq, gap_wait_until_ms, waiting_seqs, state)
           VALUES ($1, $2, NULL, NULL, '[]'::jsonb, $3::jsonb)
           ON CONFLICT (session_id) DO NOTHING
           RETURNING session_id`,
          [event.session_id, state.next_expected_seq, JSON.stringify(state)]
        );

        if (ins.rowCount && ins.rowCount > 0) {
          await client.query(
            `INSERT INTO night_events (session_id, seq, payload_canonical, status, body)
             VALUES ($1, $2, $3, $4, $5::jsonb)`,
            [event.session_id, event.seq, payloadCanonical, resp.status, JSON.stringify(resp.body)]
          );
          await client.query('COMMIT');
          return resp;
        }

        // Duplicate SESSION_START
        const existing = await client.query<{
          payload_canonical: string;
          status: number;
          body: DecisionResponse | ErrorResponse;
        }>(
          `SELECT payload_canonical, status, body FROM night_events WHERE session_id = $1 AND seq = $2`,
          [event.session_id, event.seq]
        );
        await client.query('COMMIT');
        if (existing.rowCount && existing.rowCount > 0) {
          const row = existing.rows[0];
          if (row.payload_canonical === payloadCanonical) {
            return { status: row.status, body: row.body };
          }
          return { status: 409, body: { error: 'PAYLOAD_MISMATCH' } };
        }
        return { status: 409, body: { error: 'STALE_SEQ' } };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    }

    // Pre-compile RULES_UPDATE outside DB lock so we never hold row locks during external LLM call if any
    let precompiledRuleset: CompiledRuleset | null = null;
    let rulesUpdateFailed = false;
    if (event.type === 'RULES_UPDATE') {
      try {
        precompiledRuleset = await compileRuleset(event.rules!);
      } catch {
        rulesUpdateFailed = true;
      }
    }

    // Transactional loop with row lock and gap waiting
    let registeredWaiting = false;
    let knownNextSeq = 0;
    let knownGapSeq: number | null = null;
    let knownGapUntilMs: number | null = null;

    while (true) {
      // Lock-free pre-check once registered as waiting, so waiting requests never contend on FOR UPDATE
      if (
        registeredWaiting &&
        knownGapSeq === knownNextSeq &&
        knownGapUntilMs !== null &&
        event.seq > knownNextSeq
      ) {
        const pollRes = await this.pool.query<{
          next_expected_seq: number;
          gap_wait_seq: number | null;
          gap_wait_until_ms: string | null;
          now_ms: string;
        }>(
          `SELECT next_expected_seq, gap_wait_seq, gap_wait_until_ms,
                  (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::bigint AS now_ms
           FROM night_sessions
           WHERE session_id = $1`,
          [event.session_id]
        );
        if (pollRes.rowCount && pollRes.rowCount > 0) {
          const p = pollRes.rows[0];
          knownNextSeq = p.next_expected_seq;
          knownGapSeq = p.gap_wait_seq;
          knownGapUntilMs = p.gap_wait_until_ms !== null ? Number(p.gap_wait_until_ms) : null;
          const pNowMs = Number(p.now_ms);
          if (
            event.seq > knownNextSeq &&
            knownGapSeq === knownNextSeq &&
            knownGapUntilMs !== null &&
            pNowMs < knownGapUntilMs
          ) {
            const dist = event.seq - knownNextSeq;
            const stepSleep = dist <= 3 ? 20 : 60;
            const remaining = knownGapUntilMs - pNowMs;
            await sleep(Math.min(stepSleep, Math.max(5, remaining)));
            continue;
          }
        }
      }

      let waitMs = 0;
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        const sessRes = await client.query<{
          next_expected_seq: number;
          gap_wait_seq: number | null;
          gap_wait_until_ms: string | null;
          waiting_seqs: number[];
          state: SessionState;
          now_ms: string;
          existing_payload: string | null;
          existing_status: number | null;
          existing_body: DecisionResponse | ErrorResponse | null;
        }>(
          `SELECT s.next_expected_seq, s.gap_wait_seq, s.gap_wait_until_ms, s.waiting_seqs, s.state,
                  (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::bigint AS now_ms,
                  e.payload_canonical AS existing_payload, e.status AS existing_status, e.body AS existing_body
           FROM night_sessions s
           LEFT JOIN night_events e ON e.session_id = s.session_id AND e.seq = $2
           WHERE s.session_id = $1
           FOR UPDATE OF s`,
          [event.session_id, event.seq]
        );

        if (sessRes.rowCount === 0) {
          await client.query('ROLLBACK');
          throw new ValidationError(400, 'UNKNOWN_SESSION');
        }

        const row = sessRes.rows[0];
        if (row.existing_payload !== null && row.existing_status !== null && row.existing_body !== null) {
          await client.query('COMMIT');
          if (row.existing_payload === payloadCanonical) {
            return { status: row.existing_status, body: row.existing_body };
          }
          return { status: 409, body: { error: 'PAYLOAD_MISMATCH' } };
        }

        const state = row.state;
        state.next_expected_seq = row.next_expected_seq;
        state.gap_wait_seq = row.gap_wait_seq;
        state.gap_wait_until_ms = row.gap_wait_until_ms !== null ? Number(row.gap_wait_until_ms) : null;
        state.waiting_seqs = Array.isArray(row.waiting_seqs) ? row.waiting_seqs : [];
        const nowMs = Number(row.now_ms);

        // Validate against session accounts (400 does not consume seq)
        validateEventAgainstSession(event, state);

        // Stale seq
        if (event.seq < state.next_expected_seq) {
          await client.query('COMMIT');
          return { status: 409, body: { error: 'STALE_SEQ' } };
        }

        if (event.seq > state.next_expected_seq) {
          const alreadyInWaiting = state.waiting_seqs.includes(event.seq);
          const needGapInit =
            state.gap_wait_seq !== state.next_expected_seq || state.gap_wait_until_ms === null;
          if (!alreadyInWaiting) {
            state.waiting_seqs.push(event.seq);
          }
          if (needGapInit) {
            state.gap_wait_seq = state.next_expected_seq;
            state.gap_wait_until_ms = nowMs + state.config.gap_timeout_ms;
          }

          if (nowMs >= state.gap_wait_until_ms!) {
            advancePastMissingSeqs(state);
            if (event.seq > state.next_expected_seq) {
              state.gap_wait_seq = state.next_expected_seq;
              state.gap_wait_until_ms = nowMs + state.config.gap_timeout_ms;
              await client.query(
                `UPDATE night_sessions
                 SET next_expected_seq = $2, gap_wait_seq = $3, gap_wait_until_ms = $4, waiting_seqs = $5::jsonb, updated_at = NOW()
                 WHERE session_id = $1`,
                [
                  event.session_id,
                  state.next_expected_seq,
                  state.gap_wait_seq,
                  state.gap_wait_until_ms,
                  JSON.stringify(state.waiting_seqs),
                ]
              );
              await client.query('COMMIT');
              registeredWaiting = true;
              knownNextSeq = state.next_expected_seq;
              knownGapSeq = state.gap_wait_seq;
              knownGapUntilMs = state.gap_wait_until_ms;
              waitMs = 20;
            }
          } else {
            const dist = event.seq - state.next_expected_seq;
            const stepSleep = dist <= 3 ? 20 : 60;
            waitMs = Math.min(stepSleep, Math.max(5, state.gap_wait_until_ms! - nowMs));
            if (!alreadyInWaiting || needGapInit) {
              await client.query(
                `UPDATE night_sessions
                 SET gap_wait_seq = $2, gap_wait_until_ms = $3, waiting_seqs = $4::jsonb, updated_at = NOW()
                 WHERE session_id = $1`,
                [
                  event.session_id,
                  state.gap_wait_seq,
                  state.gap_wait_until_ms,
                  JSON.stringify(state.waiting_seqs),
                ]
              );
            }
            await client.query('COMMIT');
            registeredWaiting = true;
            knownNextSeq = state.next_expected_seq;
            knownGapSeq = state.gap_wait_seq;
            knownGapUntilMs = state.gap_wait_until_ms;
          }
        }

        if (event.seq === state.next_expected_seq) {
          state.waiting_seqs = state.waiting_seqs.filter((s) => s !== event.seq);
          let resp: StoreResponse;
          if (event.type === 'RULES_UPDATE') {
            if (rulesUpdateFailed || !precompiledRuleset) {
              resp = { status: 422, body: { error: 'COMPILATION_FAILED' } };
            } else {
              state.ruleset = precompiledRuleset;
              state.history.push({ seq: event.seq, tsMs, event });
              resp = { status: 200, body: ACK_BODY };
            }
          } else {
            resp = { status: 200, body: processValidatedEvent(event, tsMs, state) };
          }

          state.next_expected_seq = event.seq + 1;
          if (state.waiting_seqs.some((s) => s > state.next_expected_seq)) {
            state.gap_wait_seq = state.next_expected_seq;
            state.gap_wait_until_ms = nowMs + state.config.gap_timeout_ms;
          } else {
            state.gap_wait_seq = null;
            state.gap_wait_until_ms = null;
          }

          await client.query(
            `WITH ins AS (
               INSERT INTO night_events (session_id, seq, payload_canonical, status, body)
               VALUES ($1, $2, $3, $4, $5::jsonb)
             )
             UPDATE night_sessions
             SET next_expected_seq = $6, gap_wait_seq = $7, gap_wait_until_ms = $8, waiting_seqs = $9::jsonb, state = $10::jsonb, updated_at = NOW()
             WHERE session_id = $1`,
            [
              event.session_id,
              event.seq,
              payloadCanonical,
              resp.status,
              JSON.stringify(resp.body),
              state.next_expected_seq,
              state.gap_wait_seq,
              state.gap_wait_until_ms,
              JSON.stringify(state.waiting_seqs),
              JSON.stringify(state),
            ]
          );
          await client.query('COMMIT');
          return resp;
        }
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }

      if (waitMs > 0) {
        await sleep(waitMs);
      }
    }
  }
}

let defaultStore: SessionStore | null = null;

export function getDefaultStore(): SessionStore {
  if (!defaultStore) {
    const dbUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
    defaultStore = dbUrl ? new PostgresSessionStore(dbUrl) : new MemorySessionStore();
  }
  return defaultStore;
}
