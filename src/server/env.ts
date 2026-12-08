import fs from "node:fs";
import { z } from "zod";

if (typeof process.loadEnvFile === "function" && !process.env.DATABASE_URL && fs.existsSync(".env")) {
  process.loadEnvFile(".env");
}

const Env = z.object({
  NODE_ENV: z.string().default("development"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  DATABASE_URL_UNPOOLED: z.string().optional(),
  TEST_DATABASE_URL: z.string().optional(),

  SESSION_SECRET: z.string().min(32, "SESSION_SECRET must be >= 32 chars"),
  SESSION_HOURS: z.coerce.number().default(8),
  CRON_SECRET: z.string().min(16, "CRON_SECRET is required"),

  ADMIN_EMAIL: z.string().email("ADMIN_EMAIL must be valid email").default("admin@mams.local"),
  ADMIN_PASSWORD: z.string().min(8, "ADMIN_PASSWORD must be >= 8 chars").default("ChangeMe!2026"),

  SMTP_URL: z.preprocess((val) => (val === "" ? undefined : val), z.string().url("SMTP_URL must be valid URL").optional()),
  EMAIL_FROM: z.string().default("alerts@mams.local"),
  APP_BASE_URL: z.preprocess((val) => (val === "" ? undefined : val), z.string().url("APP_BASE_URL must be valid URL").optional()),

  // Shared secret(s) for the machine-to-machine ingest endpoint (POST /api/ingest).
  // Comma-separate two keys to rotate without downtime. Validated at request time (not here)
  // so a bad value disables ingest instead of taking the whole dashboard down.
  INGEST_API_KEY: z.preprocess((val) => (val === "" ? undefined : val), z.string().optional()),

  // Optional Firebase Realtime Database sync for Node1 (Tank 1)
  FIREBASE_RTDB_URL: z.preprocess(
    (val) => (val === "" || val === "disabled" ? undefined : val),
    z.string().url("FIREBASE_RTDB_URL must be valid URL").optional()
  ),
  FIREBASE_AUTH_TOKEN: z.preprocess((val) => (val === "" ? undefined : val), z.string().optional()),
  FIREBASE_NODE_PATH: z.string().default("Node1"),
  FIREBASE_TANK_ID: z.coerce.number().int().positive().default(1),
});

export type EnvConfig = z.infer<typeof Env>;

let cached: EnvConfig | undefined;

export function env(): EnvConfig {
  if (cached) return cached;

  const defaultSessionSecret =
    process.env.NODE_ENV === "production" ? undefined : "dev-only-secret-dev-only-secret-dev-only-secret-must-be-32-chars";

  const defaultCronSecret =
    process.env.NODE_ENV === "production" ? undefined : "dev-cron-secret-dev-cron-secret-32ch";

  const defaultFirebaseUrl =
    process.env.VERCEL === "1" && process.env.FIREBASE_RTDB_URL === undefined
      ? "https://waterlevel-240da-default-rtdb.firebaseio.com"
      : process.env.FIREBASE_RTDB_URL;

  const parsed = Env.safeParse({
    ...process.env,
    SESSION_SECRET: process.env.SESSION_SECRET ?? defaultSessionSecret,
    CRON_SECRET: process.env.CRON_SECRET ?? defaultCronSecret,
    FIREBASE_RTDB_URL: defaultFirebaseUrl,
  });

  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join(", ");
    throw new Error(`Environment validation failed: ${issues}`);
  }

  const e = parsed.data;

  if (e.NODE_ENV === "production" && process.env.APP_ENV === "production") {
    if (e.ADMIN_PASSWORD === "ChangeMe!2026") {
      throw new Error("Refusing to start in production with default ADMIN_PASSWORD");
    }
    if (e.SESSION_SECRET.startsWith("dev-only-secret") || e.SESSION_SECRET.startsWith("change-me")) {
      throw new Error("Refusing to start in production with insecure SESSION_SECRET");
    }
  }

  return (cached = e);
}

export function resetEnvCache(): void {
  cached = undefined;
}
