import { z } from "zod";
import { now } from "../clock";
import { q, q1 } from "../db";
import { env } from "../env";
import { logger } from "../logger";
import { ingestReadings } from "./ingest";

const IST_OFFSET_MS = 330 * 60_000;
const MAX_FUTURE_MS = 5 * 60_000;
const MAX_AGE_MS = 365 * 24 * 3600_000;

const FirebaseEntrySchema = z.object({
  Level: z.coerce.number().finite().min(0).max(50_000).optional(),
  distance_mm: z.coerce.number().finite().min(0).max(50_000).optional(),
  Battery: z.coerce.number().finite().min(0).max(100).optional(),
  TimestampIST: z.string().trim().optional(),
});

export interface FirebaseSyncResult {
  enabled: boolean;
  received: number;
  inserted: number;
  duplicates: number;
  cursor: string | null;
}

/**
 * Parses `DD-MM-YYYY HH:mm:ss(.SSS)` in IST (UTC+05:30) or `YYYY-MM-DD_HH-mm-ss-SSS`
 * Firebase keys into UTC epoch milliseconds.
 */
export function parseFirebaseTimestampIST(raw: string | undefined, fallbackKey?: string): number | null {
  if (raw) {
    // Format: "08-12-2026 13:24:50.540" or "08-12-2026 13:24:50"
    const m = /^(\d{2})-(\d{2})-(\d{4})\s+(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/.exec(raw.trim());
    if (m) {
      const day = Number(m[1]);
      const month = Number(m[2]);
      const year = Number(m[3]);
      const hour = Number(m[4]);
      const min = Number(m[5]);
      const sec = Number(m[6]);
      const ms = m[7] ? Number(m[7].padEnd(3, "0")) : 0;

      const utcProbe = new Date(Date.UTC(year, month - 1, day, hour, min, sec, ms));
      if (
        utcProbe.getUTCFullYear() === year &&
        utcProbe.getUTCMonth() === month - 1 &&
        utcProbe.getUTCDate() === day &&
        hour <= 23 &&
        min <= 59 &&
        sec <= 59
      ) {
        return utcProbe.getTime() - IST_OFFSET_MS;
      }
      return null;
    }

    const iso = Date.parse(raw);
    if (Number.isFinite(iso) && iso > 0) return Math.round(iso);
  }

  if (fallbackKey) {
    // Format: "2026-12-08_13-24-50-540"
    const k = /^(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})-(\d{2})(?:-(\d{1,3}))?$/.exec(fallbackKey.trim());
    if (k) {
      const year = Number(k[1]);
      const month = Number(k[2]);
      const day = Number(k[3]);
      const hour = Number(k[4]);
      const min = Number(k[5]);
      const sec = Number(k[6]);
      const ms = k[7] ? Number(k[7].padEnd(3, "0")) : 0;
      const utcProbe = new Date(Date.UTC(year, month - 1, day, hour, min, sec, ms));
      if (
        utcProbe.getUTCFullYear() === year &&
        utcProbe.getUTCMonth() === month - 1 &&
        utcProbe.getUTCDate() === day
      ) {
        return utcProbe.getTime() - IST_OFFSET_MS;
      }
    }
  }

  return null;
}

/**
 * Converts a 1S Li-ion cell voltage (3.0V = 0%, 4.2V = 100%) to integer percentage.
 * Values > 5 are treated as already being a percentage (0–100).
 */
export function voltageToBatteryPct(value: number | undefined): number | null {
  if (value === undefined || !Number.isFinite(value) || value < 0) return null;
  if (value > 5) return Math.min(100, Math.round(value));
  const pct = ((value - 3.0) / (4.2 - 3.0)) * 100;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

/** Converts ultrasonic distance in millimetres to centimetres. */
export function mmToCm(mm: number | undefined): number | null {
  if (mm === undefined || !Number.isFinite(mm) || mm < 0 || mm > 50_000) return null;
  return Math.round(mm / 10);
}

/**
 * Pulls latest readings for a single configured Firebase RTDB node (default: Node1 -> tankId 1)
 * and stores them idempotently through `ingestReadings()`. Other tanks remain untouched.
 */
export async function syncFirebaseNode1(fetchImpl: typeof fetch = fetch): Promise<FirebaseSyncResult> {
  const conf = env();
  const baseUrl = conf.FIREBASE_RTDB_URL?.replace(/\/+$/, "");
  if (!baseUrl) {
    return { enabled: false, received: 0, inserted: 0, duplicates: 0, cursor: null };
  }

  const nodePath = conf.FIREBASE_NODE_PATH.replace(/^\/+|\/+$/g, "");
  const tankId = conf.FIREBASE_TANK_ID;
  const cursorKey = `firebase:${nodePath}`;

  const stateRow = await q1<{ backfill_cursor: string | null }>(
    "SELECT backfill_cursor FROM ingest_state WHERE device_id = $1",
    [cursorKey]
  );
  const lastCursor = stateRow?.backfill_cursor ?? null;

  const params = new URLSearchParams({
    orderBy: '"$key"',
    limitToLast: "30",
  });
  if (conf.FIREBASE_AUTH_TOKEN) {
    params.set("auth", conf.FIREBASE_AUTH_TOKEN);
  }

  const url = `${baseUrl}/${encodeURIComponent(nodePath)}.json?${params.toString()}`;
  const res = await fetchImpl(url, {
    cache: "no-store",
    signal: AbortSignal.timeout(5000),
  });

  if (!res.ok) {
    throw new Error(`Firebase RTDB returned HTTP ${res.status}`);
  }

  const rawData = (await res.json()) as Record<string, unknown> | null;
  if (!rawData || typeof rawData !== "object") {
    return { enabled: true, received: 0, inserted: 0, duplicates: 0, cursor: lastCursor };
  }

  const currentNow = now();
  const timestampKeyRegex = /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}/;

  const candidates = Object.entries(rawData)
    .filter(([key]) => timestampKeyRegex.test(key))
    .sort(([a], [b]) => a.localeCompare(b));

  const currentBatch: {
    tankId: number;
    distanceCm: number;
    t: number;
    batteryPct?: number;
    batteryV?: number;
    gatewayId: string;
  }[] = [];

  const backfillRows: { t: number; batteryV: number }[] = [];
  let newestKey = lastCursor;
  let newestT: number | null = null;

  for (const [key, val] of candidates) {
    const parsed = FirebaseEntrySchema.safeParse(val);
    if (!parsed.success) continue;

    const mm = parsed.data.Level ?? parsed.data.distance_mm;
    const distanceCm = mmToCm(mm);
    const t = parseFirebaseTimestampIST(parsed.data.TimestampIST, key);

    if (distanceCm === null || t === null) continue;
    if (t > currentNow + MAX_FUTURE_MS || t < currentNow - MAX_AGE_MS) continue;

    const batteryV =
      parsed.data.Battery !== undefined && parsed.data.Battery <= 5
        ? Number(parsed.data.Battery.toFixed(3))
        : undefined;

    if (lastCursor && key <= lastCursor) {
      if (batteryV !== undefined) {
        backfillRows.push({ t, batteryV });
      }
      continue;
    }

    const batteryPct = voltageToBatteryPct(parsed.data.Battery);
    currentBatch.push({
      tankId,
      distanceCm,
      t,
      ...(batteryPct !== null ? { batteryPct } : {}),
      ...(batteryV !== undefined ? { batteryV } : {}),
      gatewayId: `firebase-${nodePath.toLowerCase()}`,
    });

    newestKey = key;
    newestT = t;
  }

  // Safely backfill battery_v on recent existing rows if it was NULL before migration 009
  if (backfillRows.length > 0) {
    const devRow = await q1<{ device_id: string | null }>(
      "SELECT device_id FROM tanks WHERE id = $1",
      [tankId]
    );
    if (devRow?.device_id) {
      for (const row of backfillRows) {
        await q(
          "UPDATE readings SET battery_v = $1 WHERE device_id = $2 AND t = $3 AND battery_v IS NULL",
          [row.batteryV, devRow.device_id, row.t]
        );
      }
    }
  }

  const batch = currentBatch;

  if (batch.length === 0) {
    return { enabled: true, received: 0, inserted: 0, duplicates: 0, cursor: lastCursor };
  }

  const result = await ingestReadings(batch, "firebase-rtdb");

  if (newestKey) {
    await q(
      `INSERT INTO ingest_state (device_id, last_t, last_uplink_at, last_gateway_id, backfill_cursor)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (device_id) DO UPDATE SET
         last_t = EXCLUDED.last_t,
         last_uplink_at = EXCLUDED.last_uplink_at,
         last_gateway_id = EXCLUDED.last_gateway_id,
         backfill_cursor = EXCLUDED.backfill_cursor`,
      [cursorKey, newestT, currentNow, `firebase-${nodePath.toLowerCase()}`, newestKey]
    );
  }

  logger.info("Firebase node sync completed", {
    nodePath,
    tankId,
    received: result.received,
    inserted: result.inserted,
    duplicates: result.duplicates,
    cursor: newestKey,
  });

  return {
    enabled: true,
    received: result.received,
    inserted: result.inserted,
    duplicates: result.duplicates,
    cursor: newestKey,
  };
}
