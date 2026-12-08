-- 010_job_locks.sql: Distributed lease locks safe across serverless instances and connection poolers
CREATE TABLE IF NOT EXISTS job_locks (
  name       TEXT PRIMARY KEY,
  owner      TEXT NOT NULL,
  locked_at  BIGINT NOT NULL,
  expires_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_job_locks_expires_at ON job_locks (expires_at);
