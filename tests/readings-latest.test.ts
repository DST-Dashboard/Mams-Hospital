import { describe, it, expect, vi, beforeEach } from "vitest";
import { GET } from "../src/app/api/readings/route";
import * as guard from "../src/server/auth/guard";
import * as tanksRepo from "../src/server/repos/tanks";
import * as readingsRepo from "../src/server/repos/readings";

describe("GET /api/readings?latest=1", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("returns only the single latest derived reading when latest=1", async () => {
    vi.spyOn(guard, "requireRole").mockResolvedValue({
      uid: 1,
      role: "viewer",
      name: "Viewer",
    });
    vi.spyOn(tanksRepo, "getTank").mockResolvedValue({
      id: 1,
      deviceId: "wio-e5-node-01",
      label: "Tank 1 - Emergency Ward",
      zone: "Emergency",
      location: "Block A Roof",
      status: "active",
      geometry: {
        heightCm: 250,
        deadZoneCm: 25,
        shape: { kind: "rectangle", widthCm: 480, lengthCm: 670 },
      },
      thresholds: {
        warnPct: 40,
        critPct: 20,
        emptyPct: 5,
        overflowMarginCm: 10,
        persistence: 2,
        cooldownMin: 30,
        hysteresisPct: 3,
        noDataMin: 15,
      },
      dimsConfirmed: true,
      simulated: false,
      deletedAt: null,
    });
    vi.spyOn(readingsRepo, "latest").mockResolvedValue({
      t: 1796812617332,
      distanceCm: 195,
      batteryPct: 100,
      batteryV: 4.244,
      rssi: null,
      snr: null,
      source: "api",
      userId: null,
    });

    const req = new Request("https://mams-hospital-app.vercel.app/api/readings?tankId=1&latest=1");
    const res = await GET(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.tankId).toBe(1);
    expect(body.deviceId).toBe("wio-e5-node-01");
    expect(body.latest).toEqual({
      t: 1796812617332,
      distanceCm: 195,
      levelCm: 55,
      levelPct: 22,
      volumeL: 17688,
      quality: "ok",
      batteryPct: 100,
      batteryV: 4.244,
      rssi: null,
      snr: null,
      source: "api",
      userId: null,
    });
  });
});
