import { fail, handle, ok } from "@/server/http";
import { isCronAuthorized } from "@/server/jobs/cron-auth";
import { runTick } from "@/server/jobs/tick";
import { logger } from "@/server/logger";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 10;

export const GET = handle(async (req: Request) => {
  if (!isCronAuthorized(req)) {
    return fail(401, "Unauthorized");
  }

  const url = new URL(req.url);
  const full = url.searchParams.get("full") === "1";
  const startedAt = Date.now();

  logger.info("Cron execution started", { endpoint: "/api/cron/tick", full });

  try {
    const executed = await runTick({ full });
    const durationMs = Date.now() - startedAt;

    logger.info("Cron execution completed", {
      endpoint: "/api/cron/tick",
      full,
      executed,
      durationMs,
    });

    return ok({ ok: true, executed, durationMs, asOf: Date.now() });
  } catch (err) {
    logger.error("Cron execution failed", err, {
      endpoint: "/api/cron/tick",
      full,
      durationMs: Date.now() - startedAt,
    });
    return fail(500, "Cron tick failed");
  }
});
