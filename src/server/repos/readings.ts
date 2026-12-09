import { q, tx } from "../db";
import type { Reading } from "@/domain";

interface ReadingRow {
  t: number;
  distance_cm: number | null;
  f_cnt: number | null;
  rssi: number | null;
  snr: number | null;
  battery_pct: number | null;
  battery_v?: number | null;
  source?: string | null;
  user_id?: number | null;
}

const map = (r: ReadingRow): Reading => ({
  t: Number(r.t),
  distanceCm: r.distance_cm,
  fCnt: r.f_cnt,
  rssi: r.rssi,
  snr: r.snr,
  batteryPct: r.battery_pct,
  batteryV: r.battery_v ?? null,
  source: r.source ?? "manual",
  userId: r.user_id ? Number(r.user_id) : null,
});

/** Inclusive range, ascending. Uses (device_id, t) primary index. */
export async function range(deviceId: string, from: number, to: number): Promise<Reading[]> {
  const rows = await q<ReadingRow>(
    "SELECT t, distance_cm, f_cnt, rssi, snr, battery_pct, battery_v, source, user_id FROM readings WHERE device_id = $1 AND t BETWEEN $2 AND $3 ORDER BY t ASC",
    [deviceId, from, to]
  );
  return rows.map(map);
}

/** Last `n` readings at or before `asOf`, returned ascending. */
export async function recent(deviceId: string, n: number, asOf: number): Promise<Reading[]> {
  const rows = await q<ReadingRow>(
    "SELECT t, distance_cm, f_cnt, rssi, snr, battery_pct, battery_v, source, user_id FROM readings WHERE device_id = $1 AND t <= $2 ORDER BY t DESC LIMIT $3",
    [deviceId, asOf, n]
  );
  return rows.map(map).reverse();
}

export async function latest(deviceId: string, asOf: number): Promise<Reading | undefined> {
  const rec = await recent(deviceId, 1, asOf);
  return rec[0];
}

export async function countAll(): Promise<number> {
  const rows = await q<{ count: string | number }>("SELECT count(*)::int as count FROM readings");
  return Number(rows[0]?.count ?? 0);
}

export async function maxT(): Promise<number | null> {
  const rows = await q<{ max_t: number | null }>("SELECT max(t) as max_t FROM readings");
  return rows[0]?.max_t ? Number(rows[0].max_t) : null;
}

export interface InsertReading {
  deviceId: string;
  t: number;
  distanceCm: number | null;
  fCnt?: number | null;
  rssi?: number | null;
  snr?: number | null;
  batteryPct?: number | null;
  batteryV?: number | null;
  gatewayId?: string | null;
  source?: string;
  userId?: number | null;
}

const INSERT_CHUNK_SIZE = 500;
const COLS_PER_ROW = 11;

function buildBatchInsert(chunk: InsertReading[], returning: boolean): { sql: string; params: unknown[] } {
  const placeholders: string[] = [];
  const params: unknown[] = [];

  for (let i = 0; i < chunk.length; i++) {
    const r = chunk[i]!;
    const base = i * COLS_PER_ROW;
    placeholders.push(
      `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11})`
    );
    params.push(
      r.deviceId,
      r.t,
      r.distanceCm,
      r.fCnt ?? null,
      r.rssi ?? null,
      r.snr ?? null,
      r.batteryPct ?? null,
      r.batteryV ?? null,
      r.gatewayId ?? null,
      r.source ?? "manual",
      r.userId ?? null
    );
  }

  const sql = `INSERT INTO readings (device_id, t, distance_cm, f_cnt, rssi, snr, battery_pct, battery_v, gateway_id, source, user_id)
     VALUES ${placeholders.join(", ")}
     ON CONFLICT (device_id, t) DO NOTHING${returning ? " RETURNING device_id, t" : ""}`;

  return { sql, params };
}

/**
 * Same idempotent insert as `upsertMany`, but reports per row whether it was stored (`true`)
 * or ignored because that device+time already existed (`false`). All rows commit or none do.
 */
export async function upsertManyWithResults(rows: InsertReading[]): Promise<boolean[]> {
  if (rows.length === 0) return [];

  return await tx(async (client) => {
    const stored: boolean[] = [];
    for (let offset = 0; offset < rows.length; offset += INSERT_CHUNK_SIZE) {
      const chunk = rows.slice(offset, offset + INSERT_CHUNK_SIZE);
      const { sql, params } = buildBatchInsert(chunk, true);
      const res = await client.query<{ device_id: string; t: number }>(sql, params);
      const insertedKeys = new Set(res.rows.map((row) => `${row.device_id}:${Number(row.t)}`));

      for (const r of chunk) {
        const key = `${r.deviceId}:${r.t}`;
        if (insertedKeys.has(key)) {
          insertedKeys.delete(key);
          stored.push(true);
        } else {
          stored.push(false);
        }
      }
    }
    return stored;
  });
}

/**
 * Idempotent insert (same device+time ignored).
 * Returns number of rows actually inserted.
 */
export async function upsertMany(rows: InsertReading[]): Promise<number> {
  if (rows.length === 0) return 0;

  return await tx(async (client) => {
    let inserted = 0;
    for (let offset = 0; offset < rows.length; offset += INSERT_CHUNK_SIZE) {
      const chunk = rows.slice(offset, offset + INSERT_CHUNK_SIZE);
      const { sql, params } = buildBatchInsert(chunk, false);
      const res = await client.query(sql, params);
      inserted += res.rowCount ?? 0;
    }
    return inserted;
  });
}
