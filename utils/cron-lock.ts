import { getInitializedDbPool } from "@/utils/db/db-service";

const DEFAULT_LOCK_MS = 55_000;

/**
 * Claim a named job so overlapping cron invocations do not run payment
 * recovery twice. Uses a row lock with expiry so it works through a
 * transaction-mode pooler (Neon).
 */
export async function tryAcquireCronLock(
  jobName: string,
  ttlMs: number = DEFAULT_LOCK_MS
): Promise<boolean> {
  const pool = await getInitializedDbPool();
  const lockedUntil = new Date(Date.now() + ttlMs).toISOString();
  const result = await pool.query(
    `INSERT INTO cron_job_locks (job_name, locked_until)
     VALUES ($1, $2::timestamptz)
     ON CONFLICT (job_name) DO UPDATE
       SET locked_until = EXCLUDED.locked_until,
           updated_at = NOW()
       WHERE cron_job_locks.locked_until < NOW()
     RETURNING job_name`,
    [jobName, lockedUntil]
  );
  return (result.rowCount ?? 0) > 0;
}

export async function releaseCronLock(jobName: string): Promise<void> {
  const pool = await getInitializedDbPool();
  await pool.query(
    `UPDATE cron_job_locks
     SET locked_until = NOW(), updated_at = NOW()
     WHERE job_name = $1`,
    [jobName]
  );
}
