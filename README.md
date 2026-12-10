# Night Watch — Real-Time Fraud Rule Engine

RUET CSE Fest 2K27 AI Hackathon (Byte City — Mission 01: Night Watch).

## Tech Stack

- **Language & Runtime:** TypeScript, Node.js (ESM)
- **Hosting:** Vercel Serverless Functions (`GET /`, `GET /health`, `POST /decide`)
- **Database:** Supabase PostgreSQL (`pg`) with transactional `SELECT ... FOR UPDATE` row locking
- **Testing:** Node.js test runner via `tsx`

## Architecture

- **Rule Compiler (`src/compiler.ts`):** Uses Gemini LLM batch compilation with model-cascade retry/fallback (6s budget) as primary compiler when `GEMINI_API_KEY` is configured, paired with a deterministic §1.7 English-to-AST parser fallback and strict keyword-table validation (`src/keywords.ts`).
- **Feature & Fact Evaluator (`src/features.ts`):** Computes built-in facts (`account.balance`, `txn.*`, `counterparty.*`) and sliding-window features (`f.*`) over the session's `seq`-ordered history.
- **Decision Pipeline (`src/engine.ts`):** Implements the 7-step bank mechanics pipeline (`SALARY_CREDIT`/`REMITTANCE_IN`, `ACCOUNT_FROZEN`, `INSUFFICIENT_FUNDS`, priority/ID-ordered rule evaluation, hourly Dhaka-time `HOLD` capacity, `FREEZE` actions, and `ANALYST_VERDICT` hold release/capture & `confirmed_fraud` tracking).
- **Concurrency, Out-of-Order & Idempotency (`src/store.ts`):** Uses `night_sessions` and `night_events` (`supabase/schema.sql`) for per-session locking, `gap_timeout_ms` out-of-order buffering, `STALE_SEQ` / `PAYLOAD_MISMATCH` detection, and idempotent replay.

## Endpoints

- `GET /health` → `200 {"status":"ok"}`
- `POST /decide` → Synchronous event evaluation (returns `200`, `400`, `409`, or `422`)

## Setup

### 1. Install Dependencies
```bash
npm install
```

### 2. Database Setup (Supabase PostgreSQL)
Run `supabase/schema.sql` in your Supabase SQL Editor (the service also runs `CREATE TABLE IF NOT EXISTS` automatically on startup).

### 3. Environment Variables
Set the following in `.env` (local) or Vercel Project Settings → Environment Variables:
- `DATABASE_URL` (or `POSTGRES_URL`): Supabase PostgreSQL connection string (Transaction Pooler recommended for serverless)
- `GEMINI_API_KEY` *(optional)*: Enables Gemini LLM primary rule compiler in `src/compiler.ts`
- `OPENAI_API_KEY` *(optional)*: Enables OpenAI fallback in `src/compiler.ts`

### 4. Local Development & Testing
```bash
npm run typecheck
npm run test:night0
npm test
npm run dev
```

### 5. Deployment
Deploy to Vercel with `vercel.json` (which maps `/`, `/health`, and `/decide` to `api/*.ts`). Ensure `DATABASE_URL` is configured in Vercel before evaluation.

## AI Tools Used

- **Development & Code Generation:** Google Antigravity (Gemini) for architecture design, TypeScript implementation, test verification, and documentation.
- **Runtime Rule Compilation:** Gemini API (with model cascade/fallback) and optional OpenAI API fallback in `src/compiler.ts` for translating natural-English rules into exact rule ASTs.
