import { runTick } from "./tick";
import { syncFirebaseNode1 } from "../services/firebase-sync";
import { logger } from "../logger";

const g = globalThis as unknown as { __ohtmsJobs?: NodeJS.Timeout[] };

async function runLocalCycle(): Promise<void> {
  try {
    await syncFirebaseNode1();
  } catch (err) {
    logger.error("Local Firebase sync failed", err);
  }
  try {
    await runTick();
  } catch (err) {
    logger.error("Local tick failed", err);
  }
}

export function startJobs() {
  if (process.env.VERCEL) {
    // Vercel serverless functions cannot keep long-running timers
    return;
  }

  if (g.__ohtmsJobs) return;
  const timers: NodeJS.Timeout[] = [];

  // Run cycle every 60 seconds locally (self-hosted Docker / dev)
  timers.push(
    setInterval(() => {
      void runLocalCycle();
    }, 60_000)
  );

  // Trigger once on start
  void runLocalCycle();

  g.__ohtmsJobs = timers;
  logger.info("Local job runner started");
}

export function stopJobs() {
  if (g.__ohtmsJobs) {
    for (const t of g.__ohtmsJobs) clearInterval(t);
    g.__ohtmsJobs = undefined;
  }
}
