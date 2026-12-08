import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  parseFirebaseTimestampIST,
  voltageToBatteryPct,
  mmToCm,
  syncFirebaseNode1,
} from "../src/server/services/firebase-sync";
import { resetEnvCache } from "../src/server/env";
import * as db from "../src/server/db";
import * as ingest from "../src/server/services/ingest";

describe("Firebase Node1 Sync Helpers", () => {
  it("parses DD-MM-YYYY HH:mm:ss.SSS in IST to UTC epoch ms", () => {
    const ms = parseFirebaseTimestampIST("08-12-2026 13:24:50.540");
    // 13:24:50.540 IST = 07:54:50.540 UTC
    expect(ms).toBe(Date.UTC(2026, 11, 8, 7, 54, 50, 540));
  });

  it("parses DD-MM-YYYY HH:mm:ss without milliseconds and falls back to key", () => {
    expect(parseFirebaseTimestampIST("08-12-2026 13:24:50")).toBe(
      Date.UTC(2026, 11, 8, 7, 54, 50, 0)
    );
    expect(parseFirebaseTimestampIST(undefined, "2026-12-08_13-24-50-540")).toBe(
      Date.UTC(2026, 11, 8, 7, 54, 50, 540)
    );
  });

  it("rejects invalid calendar dates", () => {
    expect(parseFirebaseTimestampIST("32-12-2026 10:00:00")).toBeNull();
    expect(parseFirebaseTimestampIST("not-a-date")).toBeNull();
  });

  it("converts Li-ion battery voltage to 0-100%", () => {
    expect(voltageToBatteryPct(4.244)).toBe(100);
    expect(voltageToBatteryPct(4.2)).toBe(100);
    expect(voltageToBatteryPct(3.6)).toBe(50);
    expect(voltageToBatteryPct(3.0)).toBe(0);
    expect(voltageToBatteryPct(2.7)).toBe(0);
    expect(voltageToBatteryPct(82)).toBe(82);
    expect(voltageToBatteryPct(undefined)).toBeNull();
  });

  it("converts millimetres to centimetres safely", () => {
    expect(mmToCm(1949)).toBe(195);
    expect(mmToCm(2042)).toBe(204);
    expect(mmToCm(0)).toBe(0);
    expect(mmToCm(-1)).toBeNull();
    expect(mmToCm(60_000)).toBeNull();
  });
});

describe("syncFirebaseNode1 integration (mocked Firebase & DB)", () => {
  const origEnv = { ...process.env };

  beforeEach(() => {
    process.env.DATABASE_URL = "postgresql://postgres:password@localhost:5432/ohtms";
    process.env.SESSION_SECRET = "test-secret-test-secret-test-secret-32-chars";
    process.env.CRON_SECRET = "test-cron-secret-32-characters-long";
    delete process.env.FIREBASE_RTDB_URL;
    resetEnvCache();
  });

  afterEach(() => {
    process.env = { ...origEnv };
    resetEnvCache();
    vi.restoreAllMocks();
  });

  it("returns enabled: false when FIREBASE_RTDB_URL is not configured", async () => {
    const res = await syncFirebaseNode1();
    expect(res).toEqual({
      enabled: false,
      received: 0,
      inserted: 0,
      duplicates: 0,
      cursor: null,
    });
  });

  it("syncs only new Node1 timestamp entries into tankId 1 and updates cursor", async () => {
    process.env.FIREBASE_RTDB_URL = "https://waterlevel-240da-default-rtdb.firebaseio.com";
    resetEnvCache();

    const nowMs = Date.UTC(2026, 11, 8, 8, 0, 0); // 13:30:00 IST
    vi.spyOn(Date, "now").mockReturnValue(nowMs);

    vi.spyOn(db, "q1")
      .mockResolvedValueOnce({ backfill_cursor: "2026-12-08_13-22-50-220" })
      .mockResolvedValueOnce({ device_id: "wio-e5-node-01" });
    const qSpy = vi.spyOn(db, "q").mockResolvedValue([]);
    const ingestSpy = vi.spyOn(ingest, "ingestReadings").mockResolvedValue({
      received: 2,
      inserted: 2,
      duplicates: 0,
      results: [],
    });

    const mockFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          "-P761Ij08Cx6w5N8rAZG": { distance_mm: 2042, node_id: "node1" },
          "2026-12-08_13-22-50-220": {
            Battery: 4.245,
            Level: 1949,
            TimestampIST: "08-12-2026 13:22:50.220",
          },
          "2026-12-08_13-23-50-060": {
            Battery: 4.245,
            Level: 1957,
            TimestampIST: "08-12-2026 13:23:50.060",
          },
          "2026-12-08_13-24-50-540": {
            Battery: 4.244,
            Level: 1949,
            TimestampIST: "08-12-2026 13:24:50.540",
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    ) as unknown as typeof fetch;

    const res = await syncFirebaseNode1(mockFetch);

    expect(res).toEqual({
      enabled: true,
      received: 2,
      inserted: 2,
      duplicates: 0,
      cursor: "2026-12-08_13-24-50-540",
    });

    // Only entries newer than cursor (13:23 and 13:24) sent to tankId 1
    expect(ingestSpy).toHaveBeenCalledTimes(1);
    const [batch] = ingestSpy.mock.calls[0]!;
    expect(batch).toEqual([
      {
        tankId: 1,
        distanceCm: 196,
        t: Date.UTC(2026, 11, 8, 7, 53, 50, 60),
        batteryPct: 100,
        batteryV: 4.245,
        gatewayId: "firebase-node1",
      },
      {
        tankId: 1,
        distanceCm: 195,
        t: Date.UTC(2026, 11, 8, 7, 54, 50, 540),
        batteryPct: 100,
        batteryV: 4.244,
        gatewayId: "firebase-node1",
      },
    ]);

    // Backfill battery_v for existing row <= cursor, plus cursor update in ingest_state
    expect(qSpy).toHaveBeenCalledTimes(2);
    expect(qSpy.mock.calls[0]![1]).toEqual([
      4.245,
      "wio-e5-node-01",
      Date.UTC(2026, 11, 8, 7, 52, 50, 220),
    ]);
    expect(qSpy.mock.calls[1]![1]).toEqual([
      "firebase:Node1",
      Date.UTC(2026, 11, 8, 7, 54, 50, 540),
      nowMs,
      "firebase-node1",
      "2026-12-08_13-24-50-540",
    ]);
  });
});
