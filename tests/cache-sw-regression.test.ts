import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import nextConfig from "../next.config";
import { middleware } from "../src/middleware";
import { ok, fail } from "../src/server/http";
import { sign, COOKIE } from "../src/server/auth/session";
import { fetcher } from "../src/lib/api";

const ROOT = path.resolve(__dirname, "..");

describe("Service Worker & Cache Regression Guards", () => {
  it("public/sw.js is a self-unregistering kill-switch with no fetch interception", () => {
    const sw = fs.readFileSync(path.join(ROOT, "public/sw.js"), "utf8");
    expect(sw).not.toContain('addEventListener("fetch"');
    expect(sw).not.toContain("addEventListener('fetch'");
    expect(sw).not.toContain("PRECACHE_ASSETS");
    expect(sw).toContain('key.startsWith("ohtms-")');
    expect(sw).toContain("self.registration.unregister()");
    expect(sw).toContain("self.skipWaiting()");
  });

  it("RootLayout does not register /sw.js and only cleans up app-owned SW and ohtms-* caches", () => {
    const layout = fs.readFileSync(path.join(ROOT, "src/app/layout.tsx"), "utf8");
    expect(layout).not.toContain("serviceWorker.register");
    expect(layout).toContain("getRegistrations");
    expect(layout).toContain("ohtms-");
    expect(layout).toContain("ohtms:chunk-reload-ts");
  });

  it("next.config.ts enforces private no-store on APIs & authenticated routes without disabling _next/static", async () => {
    const rules = await nextConfig.headers!();
    const bySource = new Map(rules.map((r) => [r.source, r.headers]));

    const swHeaders = bySource.get("/sw.js") ?? [];
    expect(swHeaders).toContainEqual({
      key: "Cache-Control",
      value: "public, max-age=0, must-revalidate",
    });

    for (const route of ["/api/:path*", "/dashboard", "/tanks/:path*", "/admin/:path*"]) {
      const h = bySource.get(route) ?? [];
      expect(h).toContainEqual({
        key: "Cache-Control",
        value: "private, no-store, no-cache, must-revalidate",
      });
      expect(h).toContainEqual({
        key: "Vary",
        value: "Cookie",
      });
    }

    expect(bySource.has("/_next/static/:path*")).toBe(false);
  });

  it("http helpers ok() and fail() set private, no-store, no-cache, must-revalidate by default", () => {
    const resOk = ok({ hello: "world" });
    expect(resOk.headers.get("cache-control")).toBe("private, no-store, no-cache, must-revalidate");
    expect(resOk.headers.get("vary")).toBe("Cookie");

    const resFail = fail(401, "Not signed in");
    expect(resFail.headers.get("cache-control")).toBe("private, no-store, no-cache, must-revalidate");
    expect(resFail.headers.get("vary")).toBe("Cookie");
  });
});

describe("Middleware Auth & Cache Headers", () => {
  beforeEach(() => {
    process.env.SESSION_SECRET = "test-secret-test-secret-test-secret-32-chars";
  });

  it("sets private no-store on unauthenticated /dashboard -> /login redirect", async () => {
    const req = new NextRequest("https://mams-hospital-app.vercel.app/dashboard");
    const res = await middleware(req);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/login?next=%2Fdashboard");
    expect(res.headers.get("cache-control")).toBe("private, no-store, no-cache, must-revalidate");
    expect(res.headers.get("vary")).toBe("Cookie");
  });

  it("sets private no-store on unauthenticated /api/dashboard 401 response", async () => {
    const req = new NextRequest("https://mams-hospital-app.vercel.app/api/dashboard");
    const res = await middleware(req);
    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toBe("private, no-store, no-cache, must-revalidate");
  });

  it("allows authenticated /dashboard with private no-store headers", async () => {
    const token = await sign(
      { uid: 1, role: "admin", name: "Admin" },
      process.env.SESSION_SECRET!,
      24
    );
    const req = new NextRequest("https://mams-hospital-app.vercel.app/dashboard", {
      headers: { cookie: `${COOKIE}=${token}` },
    });
    const res = await middleware(req);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store, no-cache, must-revalidate");
    expect(res.headers.get("vary")).toBe("Cookie");
  });
});

describe("Client Fetcher Cache Policy", () => {
  it("passes cache: 'no-store' and credentials: 'same-origin'", async () => {
    const fetchSpy = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    );
    vi.stubGlobal("fetch", fetchSpy);
    try {
      await fetcher("/api/dashboard");
      expect(fetchSpy).toHaveBeenCalledWith("/api/dashboard", {
        credentials: "same-origin",
        cache: "no-store",
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
