import { NextResponse, type NextRequest } from "next/server";
import { COOKIE, verify } from "@/server/auth/session";

// Public: login page, recovery pages, kiosk, auth endpoints, health, cron, and machine ingest
// (/api/ingest has no login cookie by design; the route itself enforces the INGEST_API_KEY)
const PUBLIC = [
  /^\/login$/,
  /^\/forgot-password$/,
  /^\/reset-password$/,
  /^\/kiosk$/,
  /^\/api\/auth\//,
  /^\/api\/health$/,
  /^\/api\/cron\//,
  /^\/api\/ingest$/,
];

const NO_STORE = "private, no-store, no-cache, must-revalidate";

function withNoStore(res: NextResponse): NextResponse {
  res.headers.set("Cache-Control", NO_STORE);
  res.headers.set("Pragma", "no-cache");
  res.headers.set("Vary", "Cookie");
  return res;
}

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (PUBLIC.some((r) => r.test(pathname))) {
    if (pathname.startsWith("/api/")) {
      return withNoStore(NextResponse.next());
    }
    return NextResponse.next();
  }

  const secret =
    process.env.SESSION_SECRET ??
    (process.env.NODE_ENV === "production" ? "" : "dev-only-secret-dev-only-secret-dev-only-secret-must-be-32-chars");

  const session = await verify(req.cookies.get(COOKIE)?.value, secret);
  if (session) return withNoStore(NextResponse.next());

  if (pathname.startsWith("/api/")) {
    return withNoStore(NextResponse.json({ error: "Not signed in" }, { status: 401 }));
  }

  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.searchParams.set("next", pathname);
  return withNoStore(NextResponse.redirect(url));
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\..*).*)"] };
