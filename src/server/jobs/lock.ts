import crypto from "node:crypto";
import type { PoolClient } from "pg";
import { now } from "../clock";
import { q } from "../db";
import { logger } from "../logger";

export interface JobLockHandle {
  name: string;
  owner: string;
  lockedAt: number;
  expiresAt: number;
}

const DEFAULT_TTL_MS = 20_000;

/** Deterministic signed 32-bit integer key for PostgreSQL advisory locks. */
export function advisoryLockKey(name: string): number {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0;
  }
  return hash;
}

/**
 * Acquires a PostgreSQL transaction-scoped advisory lock inside an active `tx()` client.
 * Safe for both direct PostgreSQL and PgBouncer transaction pooling.
 */
export async function tryAdvisoryXactLock(client: PoolClient, name: string): Promise<boolean> {
  const key = advisoryLockKey(name);
  const res = await client.query<{ locked: boolean }>(
    "SELECT pg_try_advisory_xact_lock($1) AS locked",
    [key]
  );
  return Boolean(res.rows[0]?.locked);
}

/**
 * Acquires a distributed database-backed lease lock.
 * Safe across Vercel serverless instances and connection poolers (PgBouncer/Neon).
 * Expired leases (e.g. from crashed or timed-out invocations) are automatically reclaimed.
 */
export async function acquireJobLock(
  name: string,
  ttlMs = DEFAULT_TTL_MS,
  nowMs = now()
): Promise<JobLockHandle | null> {
  const owner = crypto.randomUUID();
  const expiresAt = nowMs + ttlMs;

  const rows = await q<{ name: string }>(
    `INSERT INTO job_locks (name, owner, locked_at, expires_at)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (name) DO UPDATE
       SET owner = EXCLUDED.owner,
           locked_at = EXCLUDED.locked_at,
           expires_at = EXCLUDED.expires_at
       WHERE job_locks.expires_at <= $3
     RETURNING name`,
    [name, owner, nowMs, expiresAt]
  );

  if (rows.length === 0) {
    return null;
  }

  return {
    name,
    owner,
    lockedAt: nowMs,
    expiresAt,
  };
}

/**
 * Releases a previously acquired lock only if the caller still owns it.
 */
export async function releaseJobLock(handle: JobLockHandle): Promise<boolean> {
  try {
    const rows = await q<{ name: string }>(
      "DELETE FROM job_locks WHERE name = $1 AND owner = $2 RETURNING name",
      [handle.name, handle.owner]
    );
    return rows.length > 0;
  } catch (err) {
    logger.warn("Failed to release job lock cleanly; lease will expire automatically", {
      lockName: handle.name,
      expiresAt: handle.expiresAt,
      reason: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}
