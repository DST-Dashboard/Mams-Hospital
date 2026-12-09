import crypto from "node:crypto";
import { env } from "../env";

function sha256(value: string): Buffer {
  return crypto.createHash("sha256").update(value, "utf8").digest();
}

/**
 * Constant-time bearer token check against `CRON_SECRET`.
 */
export function isCronAuthorized(req: Request): boolean {
  const authHeader = req.headers.get("authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return false;
  }

  const provided = authHeader.slice("Bearer ".length).trim();
  const expected = env().CRON_SECRET;
  if (!provided || !expected) {
    return false;
  }

  return crypto.timingSafeEqual(sha256(provided), sha256(expected));
}
