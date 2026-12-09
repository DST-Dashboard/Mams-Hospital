import { fail, handle, ok } from "@/server/http";
import { isCronAuthorized } from "@/server/jobs/cron-auth";
import { recordJobRun } from "@/server/jobs/tick";
import { logger } from "@/server/logger";
import { FirebaseUpstreamError, syncFirebaseNode1 } from "@/server/services/firebase-sync";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 10;

export const GET = handle(async (req: Request) => {
  if (!isCronAuthorized(req)) {
    return fail(401, "Unauthorized");
  }

  const startedAt = Date.now();
  logger.info("Cron execution started", { endpoint: "/api/cron/firebase-sync" });

  try {
    const result = await syncFirebaseNode1();
    const durationMs = Date.now() - startedAt;

    if (!result.skipped) {
      await recordJobRun("firebase-node1", true, undefined, Date.now());
    }

    logger.info("Cron execution completed", {
      endpoint: "/api/cron/firebase-sync",
      durationMs,
      enabled: result.enabled,
      skipped: Boolean(result.skipped),
      received: result.received,
      inserted: result.inserted,
      duplicates: result.duplicates,
      backfilled: result.backfilled ?? 0,
      cursor: result.cursor,
    });

    return ok({
      ok: true,
      ...result,
      durationMs,
      asOf: Date.now(),
    });
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    const msg = (err instanceof Error ? err.message : String(err)).replace(
      /([?&]auth=)[^&\s]+/gi,
      "$1[REDACTED]"
    );
    await recordJobRun("firebase-node1", false, msg, Date.now()).catch(() => {});
    logger.error("Cron execution failed", err, {
      endpoint: "/api/cron/firebase-sync",
      durationMs,
    });

    if (err instanceof FirebaseUpstreamError) {
      return fail(502, msg);
    }
    return fail(500, "Firebase sync failed");
  }
});
