# Night Watch — Real-Time Fraud Rule Engine

RUET CSE Fest 2K27 AI Hackathon (Byte City — Mission 01: Night Watch).

## Architecture

- **Runtime:** TypeScript / Node.js deployed on Vercel Serverless Functions (`GET /health`, `POST /decide`)
- **State Store:** Supabase PostgreSQL (`night_sessions` + `night_events`) with transactional `SELECT ... FOR UPDATE` row locking per `session_id` for strict `seq` ordering, idempotency, gap timeout (`gap_timeout_ms`), and concurrency safety
- **Rule Compiler:** Fast deterministic §1.7 English-to-AST parser with Gemini (`gemini-3.5-flash-lite`) fallback and strict keyword-table validation
- **Rule Engine & Bank Mechanics:** Full 7-step decision pipeline (`SALARY_CREDIT`/`REMITTANCE_IN`, `ACCOUNT_FROZEN`, `INSUFFICIENT_FUNDS`, rule evaluation, per-hour `HOLD` capacity in Dhaka time, `FREEZE` actions, `ANALYST_VERDICT` release/capture & `confirmed_fraud` tracking)

## Endpoints

- `GET /health` → `200 {"status":"ok"}`
- `POST /decide` → Synchronous event evaluation

## Local Development & Testing

```bash
npm install
npm run typecheck
npm run test:night0
npm test
```
