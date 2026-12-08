import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestSchema, TestSchemaContext } from "./test-db";
import { q, q1 } from "@/server/db";
import { resetEnvCache } from "@/server/env";
import { createTank } from "@/server/repos/tanks";
import { upsertMany, upsertManyWithResults } from "@/server/repos/readings";
import { acquireJobLock, releaseJobLock } from "@/server/jobs/lock";
import { syncFirebaseNode1 } from "@/server/services/firebase-sync";
import { setClock } from "@/server/clock";

describe("Firebase sync & batch PostgreSQL integration", () => {
  let ctx: TestSchemaContext;
  let tankId: number;
  const deviceId = "wio-e5-node-01";
  const origEnv = { ...process.env };

  beforeAll(async () => {
    ctx = await createTestSchema();
    await q(
      "INSERT INTO devices (device_id, simulated, created_at) VALUES ($1, FALSE, $2)",
      [deviceId, Date.now()]
    );
    tankId = await createTank({
      label: "Tank 1 - Emergency Ward",
      deviceId,
      status: "active",
      shape: "cylinder",
      heightCm: 300,
      radiusCm: 100,
      deadZoneCm: 25,
      dimsConfirmed: true,
    });
  });

  afterAll(async () => {
    setClock(undefined);
    if (ctx) await ctx.cleanup();
  });

  beforeEach(async () => {
    await q("DELETE FROM readings WHERE device_id = $1", [deviceId]);
    await q("DELETE FROM ingest_state");
    await q("DELETE FROM job_locks");
    process.env.DATABASE_URL = ctx.connectionString;
    process.env.FIREBASE_RTDB_URL = "https://waterlevel-240da-default-rtdb.firebaseio.com";
    process.env.FIREBASE_NODE_PATH = "Node1";
    process.env.FIREBASE_TANK_ID = String(tankId);
    resetEnvCache();
  });

  afterEach(() => {
    setClock(undefined);
    process.env = { ...origEnv };
    resetEnvCache();
    vi.restoreAllMocks();
  });

  it("batches reading inserts and accurately reports intra-batch and existing duplicates", async () => {
    const baseT = 1796700000000;
    const first = await upsertManyWithResults([
      { deviceId, t: baseT, distanceCm: 150, source: "api" },
      { deviceId, t: baseT + 60_000, distanceCm: 155, source: "api" },
      { deviceId, t: baseT, distanceCm: 999, source: "api" }, // intra-batch duplicate
    ]);
    expect(first).toEqual([true, true, false]);

    const second = await upsertManyWithResults([
      { deviceId, t: baseT + 60_000, distanceCm: 199, source: "api" }, // already in DB
      { deviceId, t: baseT + 120_000, distanceCm: 160, source: "api" }, // new
    ]);
    expect(second).toEqual([false, true]);

    const countInserted = await upsertMany([
      { deviceId, t: baseT + 120_000, distanceCm: 160, source: "api" }, // duplicate
      { deviceId, t: baseT + 180_000, distanceCm: 165, source: "api" }, // new
    ]);
    expect(countInserted).toBe(1);
  });

  it("enforces distributed job locks and recovers from expired leases", async () => {
    const t0 = 1796700000000;
    const lock1 = await acquireJobLock("firebase-sync:Node1", 20_000, t0);
    expect(lock1).not.toBeNull();

    // Contention before expiry is rejected
    const contended = await acquireJobLock("firebase-sync:Node1", 20_000, t0 + 5_000);
    expect(contended).toBeNull();

    // After lease expiry (e.g. crashed invocation), a new caller reclaims it
    const reclaimed = await acquireJobLock("firebase-sync:Node1", 20_000, t0 + 25_000);
    expect(reclaimed).not.toBeNull();

    // Stale owner cannot release the reclaimed lock
    const staleRelease = await releaseJobLock(lock1!);
    expect(staleRelease).toBe(false);

    // Current owner releases cleanly
    const activeRelease = await releaseJobLock(reclaimed!);
    expect(activeRelease).toBe(true);
  });

  it("inserts new readings, skips duplicates, advances cursor, and backfills battery_v", async () => {
    const fixedNow = Date.UTC(2026, 11, 8, 8, 5, 0); // 13:35:00 IST
    setClock(() => fixedNow);

    // Pre-insert an older reading with NULL battery_v and a reading that would collide
    const tOld = Date.UTC(2026, 11, 8, 7, 50, 0, 0); // 13:20:00 IST
    await upsertMany([
      { deviceId, t: tOld, distanceCm: 190, batteryPct: 99, batteryV: null, source: "api" },
    ]);
    await q(
      "INSERT INTO ingest_state (device_id, last_t, last_uplink_at, backfill_cursor) VALUES ('firebase:Node1', $1, $2, $3)",
      [tOld, fixedNow - 60_000, "2026-12-08_13-20-00-000"]
    );

    const payload = {
      "2026-12-08_13-20-00-000": {
        Battery: 4.123,
        Level: 1900,
        TimestampIST: "08-12-2026 13:20:00.000",
      },
      "2026-12-08_13-25-00-000": {
        Battery: 4.21,
        Level: 1950,
        TimestampIST: "08-12-2026 13:25:00.000",
      },
      "2026-12-08_13-30-00-000": {
        Battery: 4.205,
        Level: 1960,
        TimestampIST: "08-12-2026 13:30:00.000",
      },
    };

    const mockFetch = vi.fn().mockImplementation(
      async () => new Response(JSON.stringify(payload), { status: 200 })
    ) as unknown as typeof fetch;

    const res1 = await syncFirebaseNode1(mockFetch, { retryDelayMs: 0 });
    expect(res1).toMatchObject({
      enabled: true,
      received: 2,
      inserted: 2,
      duplicates: 0,
      cursor: "2026-12-08_13-30-00-000",
      backfilled: 1,
    });

    // Verify battery_v backfilled on old row and new rows stored
    const rows = await q<{ t: number; distance_cm: number; battery_v: number | null }>(
      "SELECT t, distance_cm, battery_v FROM readings WHERE device_id = $1 ORDER BY t ASC",
      [deviceId]
    );
    expect(rows).toHaveLength(3);
    expect(rows[0]!.battery_v).toBeCloseTo(4.123, 3);
    expect(rows[1]!.distance_cm).toBe(195);
    expect(rows[2]!.battery_v).toBeCloseTo(4.205, 3);

    // Re-running with same payload produces 0 new inserts and 0 backfill updates
    const res2 = await syncFirebaseNode1(mockFetch, { retryDelayMs: 0 });
    expect(res2).toMatchObject({
      enabled: true,
      received: 0,
      inserted: 0,
      duplicates: 0,
      cursor: "2026-12-08_13-30-00-000",
      backfilled: 0,
    });
  });

  it("does not corrupt cursor on failed sync and retries cleanly without duplicates", async () => {
    const fixedNow = Date.UTC(2026, 11, 8, 8, 5, 0);
    setClock(() => fixedNow);

    const payload = {
      "2026-12-08_13-31-00-000": {
        Battery: 4.19,
        Level: 1940,
        TimestampIST: "08-12-2026 13:31:00.000",
      },
    };

    const failingFetch = vi
      .fn()
      .mockResolvedValue(new Response("Upstream down", { status: 503 })) as unknown as typeof fetch;

    await expect(syncFirebaseNode1(failingFetch, { retryDelayMs: 0 })).rejects.toThrow(
      "Firebase RTDB returned HTTP 503"
    );

    const stateAfterFail = await q1<{ backfill_cursor: string | null }>(
      "SELECT backfill_cursor FROM ingest_state WHERE device_id = 'firebase:Node1'"
    );
    expect(stateAfterFail).toBeNull();

    // Retry succeeds cleanly
    const okFetch = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify(payload), { status: 200 })) as unknown as typeof fetch;

    const res = await syncFirebaseNode1(okFetch, { retryDelayMs: 0 });
    expect(res).toMatchObject({
      enabled: true,
      received: 1,
      inserted: 1,
      duplicates: 0,
      cursor: "2026-12-08_13-31-00-000",
    });

    // Lock was released
    const locks = await q("SELECT * FROM job_locks");
    expect(locks).toHaveLength(0);
  });

  it("prevents concurrent sync executions via PostgreSQL lock", async () => {
    const fixedNow = Date.UTC(2026, 11, 8, 8, 5, 0);
    setClock(() => fixedNow);

    let releaseFirstFetch!: () => void;
    const firstFetchGate = new Promise<void>((resolve) => {
      releaseFirstFetch = resolve;
    });

    const slowFetch = vi.fn().mockImplementation(async () => {
      await firstFetchGate;
      return new Response(
        JSON.stringify({
          "2026-12-08_13-32-00-000": {
            Battery: 4.18,
            Level: 1930,
            TimestampIST: "08-12-2026 13:32:00.000",
          },
        }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;

    const p1 = syncFirebaseNode1(slowFetch, { retryDelayMs: 0 });
    // Yield briefly so p1 acquires the lock and enters slowFetch
    await new Promise((r) => setTimeout(r, 30));

    const p2 = await syncFirebaseNode1(slowFetch, { retryDelayMs: 0 });
    expect(p2.skipped).toBe(true);
    expect(p2.received).toBe(0);

    releaseFirstFetch();
    const res1 = await p1;
    expect(res1.skipped).toBeUndefined();
    expect(res1.inserted).toBe(1);
    expect(slowFetch).toHaveBeenCalledTimes(1);
  });
});
