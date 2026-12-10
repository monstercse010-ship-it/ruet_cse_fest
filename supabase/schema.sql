CREATE TABLE IF NOT EXISTS night_sessions (
  session_id TEXT PRIMARY KEY,
  next_expected_seq INTEGER NOT NULL,
  gap_wait_seq INTEGER NULL,
  gap_wait_until_ms BIGINT NULL,
  waiting_seqs JSONB NOT NULL DEFAULT '[]'::jsonb,
  state JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS night_events (
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  payload_canonical TEXT NOT NULL,
  status INTEGER NOT NULL,
  body JSONB NOT NULL,
  PRIMARY KEY (session_id, seq)
);
