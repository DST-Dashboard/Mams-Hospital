import { evaluateRules, MIN, shouldDeferForQuietHours, resolveThresholds } from "@/domain";
import { now } from "../clock";
import { logger } from "../logger";
import * as alerts from "../repos/alerts";
import * as readings from "../repos/readings";
import { listTanks, type TankRow } from "../repos/tanks";

/**
 * Reconciles pure rule results with stored alerts (open / resolve) for one tank.
 * Policies:
 *  • only `active` tanks are evaluated (maintenance ⇒ suppressed; draft/decommissioned ⇒ silent)
 *  • awaiting-first-reading: tanks with no readings never raise NO_DATA
 *  • until an admin confirms tank dimensions, level-based rules are skipped — percentages would be guesses
 *  • cooldown stops the same rule re-opening within `cooldownMin` of its previous open
 *  • quiet hours suppress non-critical alerts
 *  • expired snoozes are reopened
 */
export async function evaluateTank(
  tank: TankRow,
  asOf = now(),
  opts: { skipSnoozeReopen?: boolean } = {}
): Promise<{ opened: number; resolved: number }> {
  const out = { opened: 0, resolved: 0 };
  if (!tank.deviceId || tank.status !== "active") return out;

  if (!opts.skipSnoozeReopen) {
    await alerts.reopenExpiredSnoozes(asOf);
  }

  const thresholds = resolveThresholds(tank.thresholds);
  const recent = await readings.recent(tank.deviceId, Math.max(12, thresholds.persistence + 6), asOf);

  // Awaiting-first-reading rule: a tank with zero readings never raises NO_DATA
  if (recent.length === 0) return out;

  const latest = recent.at(-1);
  const results = evaluateRules({ readings: recent, geometry: tank.geometry, th: thresholds, now: asOf })
    .filter((r) => tank.dimsConfirmed || r.type === "NO_DATA");

  const openAlerts = await alerts.listOpenForTank(tank.id);
  const openByType = new Map(openAlerts.map((a) => [a.type, a]));

  for (const r of results) {
    const existing = openByType.get(r.type);

    // If snoozed, do not re-open or notify
    if (existing && existing.state === "snoozed") {
      continue;
    }

    if (r.raise && !existing) {
      if (shouldDeferForQuietHours(r.severity, asOf, thresholds.quietStart, thresholds.quietEnd)) {
        continue;
      }
      const last = await alerts.lastOpenedAt(tank.id, r.type);
      if (last != null && asOf - last < thresholds.cooldownMin * MIN) continue;

      await alerts.open({
        tankId: tank.id,
        type: r.type,
        severity: r.severity,
        message: r.message(tank.label),
        value: r.value ?? null,
        at: asOf,
        triggerT: latest?.t ?? null,
        triggerDistanceCm: latest?.distanceCm ?? null,
        simulated: tank.simulated,
      });
      out.opened++;
    } else if (r.clear && existing && existing.state !== "resolved") {
      await alerts.resolve(existing.id, asOf, "Automatic recovery: condition cleared");
      out.resolved++;
    }
  }

  return out;
}

export async function evaluateAll(asOf = now()): Promise<{ opened: number; resolved: number }> {
  const startedAt = Date.now();
  const tanks = await listTanks();
  const activeTanks = tanks.filter((t) => Boolean(t.deviceId) && t.status === "active");

  if (activeTanks.length > 0) {
    await alerts.reopenExpiredSnoozes(asOf);
  }

  let totalOpened = 0;
  let totalResolved = 0;
  for (const t of activeTanks) {
    const res = await evaluateTank(t, asOf, { skipSnoozeReopen: true });
    totalOpened += res.opened;
    totalResolved += res.resolved;
  }

  logger.info("Alert evaluation completed", {
    tanksEvaluated: activeTanks.length,
    opened: totalOpened,
    resolved: totalResolved,
    durationMs: Date.now() - startedAt,
  });

  return { opened: totalOpened, resolved: totalResolved };
}
