import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestSchema, TestSchemaContext } from "./test-db";
import { q, q1 } from "@/server/db";
import { resetEnvCache } from "@/server/env";
import { createTank } from "@/server/repos/tanks";
import * as tickRoute from "@/app/api/cron/tick/route";
import * as firebaseSyncRoute from "@/app/api/cron/firebase-sync/route";
import * as firebaseSyncService from "@/server/services/firebase-sync";
import { runTick } from "@/server/jobs/tick";

const CRON_SECRET = "test-cron-secret-must-be-long-enough";

function makeCronReq(path: string, authHeader?: string): Request {
  const headers: Record<string, string> = {};
  if (authHeader !== undefined) {
    headers.authorization = authHeader;
  }
  return new Request(`http://localhost${path}`, { method: "GET", headers });
}

describe("Cron API endpoints & isolation", () => {
  let ctx: TestSchemaContext;
  const origEnv = { ...process.env };

  beforeAll(async () => {
    ctx = await createTestSchema();
    await q(
      "INSERT INTO devices (device_id, simulated, created_at) VALUES ('cron-dev-01', FALSE, $1)",
      [Date.now()]
    );
    await createTank({
      label: "Cron Tank 1",
      deviceId: "cron-dev-01",
      status: "active",
      shape: "cylinder",
      heightCm: 300,
      radiusCm: 100,
      deadZoneCm: 25,
      dimsConfirmed: true,
    });
  });

  afterAll(async () => {
    if (ctx) await ctx.cleanup();
  });

  beforeEach(() => {
    process.env.DATABASE_URL = ctx.connectionString;
    process.env.CRON_SECRET = CRON_SECRET;
    process.env.FIREBASE_RTDB_URL = "https://waterlevel-240da-default-rtdb.firebaseio.com";
    resetEnvCache();
  });

  afterEach(() => {
    process.env = { ...origEnv };
    resetEnvCache();
    vi.restoreAllMocks();
  });

  describe("GET /api/cron/tick", () => {
    it("rejects missing and invalid authorization with 401", async () => {
      const missing = await tickRoute.GET(makeCronReq("/api/cron/tick"));
      expect(missing.status).toBe(401);

      const wrong = await tickRoute.GET(makeCronReq("/api/cron/tick", "Bearer wrong-secret"));
      expect(wrong.status).toBe(401);

      const nonBearer = await tickRoute.GET(makeCronReq("/api/cron/tick", CRON_SECRET));
      expect(nonBearer.status).toBe(401);
    });

    it("executes scheduled tick jobs without calling Firebase sync", async () => {
      const syncSpy = vi.spyOn(firebaseSyncService, "syncFirebaseNode1");
      const res = await tickRoute.GET(
        makeCronReq("/api/cron/tick?full=1", `Bearer ${CRON_SECRET}`)
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.ok).toBe(true);
      expect(body.executed).toMatchObject({
        alerts: true,
        escalation: true,
        notifications: true,
        simulator: true,
        retention: true,
      });
      expect(body.executed.firebaseNode1).toBeUndefined();
      expect(syncSpy).not.toHaveBeenCalled();
    });

    it("runTick does not invoke Firebase synchronization directly", async () => {
      const syncSpy = vi.spyOn(firebaseSyncService, "syncFirebaseNode1");
      await runTick({ full: true });
      expect(syncSpy).not.toHaveBeenCalled();
    });
  });

  describe("GET /api/cron/firebase-sync", () => {
    it("rejects missing and invalid authorization with 401", async () => {
      const missing = await firebaseSyncRoute.GET(makeCronReq("/api/cron/firebase-sync"));
      expect(missing.status).toBe(401);

      const wrong = await firebaseSyncRoute.GET(
        makeCronReq("/api/cron/firebase-sync", "Bearer wrong-secret")
      );
      expect(wrong.status).toBe(401);
    });

    it("executes Firebase sync with valid authorization and records job_runs", async () => {
      vi.spyOn(firebaseSyncService, "syncFirebaseNode1").mockResolvedValue({
        enabled: true,
        received: 3,
        inserted: 3,
        duplicates: 0,
        cursor: "2026-12-08_13-30-00-000",
        backfilled: 0,
      });

      const res = await firebaseSyncRoute.GET(
        makeCronReq("/api/cron/firebase-sync", `Bearer ${CRON_SECRET}`)
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toMatchObject({
        ok: true,
        enabled: true,
        received: 3,
        inserted: 3,
        duplicates: 0,
        cursor: "2026-12-08_13-30-00-000",
      });

      const jobRow = await q1<{ ok: boolean; error: string | null }>(
        "SELECT ok, error FROM job_runs WHERE name = 'firebase-node1'"
      );
      expect(jobRow?.ok).toBe(true);
      expect(jobRow?.error).toBeNull();
    });

    it("returns 502 and records failure when Firebase upstream fails", async () => {
      vi.spyOn(firebaseSyncService, "syncFirebaseNode1").mockRejectedValue(
        new firebaseSyncService.FirebaseUpstreamError("Firebase RTDB returned HTTP 503", 503)
      );

      const res = await firebaseSyncRoute.GET(
        makeCronReq("/api/cron/firebase-sync", `Bearer ${CRON_SECRET}`)
      );
      expect(res.status).toBe(502);
      const body = await res.json();
      expect(body.error).toContain("HTTP 503");

      const jobRow = await q1<{ ok: boolean; error: string | null }>(
        "SELECT ok, error FROM job_runs WHERE name = 'firebase-node1'"
      );
      expect(jobRow?.ok).toBe(false);
      expect(jobRow?.error).toContain("HTTP 503");
    });
  });
});
