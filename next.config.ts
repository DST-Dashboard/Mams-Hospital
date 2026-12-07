import type { NextConfig } from "next";

const cspHeader = `
  default-src 'self';
  script-src 'self' 'unsafe-eval' 'unsafe-inline';
  style-src 'self' 'unsafe-inline';
  img-src 'self' blob: data:;
  font-src 'self' data:;
  object-src 'none';
  base-uri 'self';
  form-action 'self';
  frame-ancestors 'none';
  connect-src 'self';
`.replace(/\s{2,}/g, " ").trim();

const PRIVATE_NO_STORE_HEADERS = [
  {
    key: "Cache-Control",
    value: "private, no-store, no-cache, must-revalidate",
  },
  {
    key: "Pragma",
    value: "no-cache",
  },
  {
    key: "Expires",
    value: "0",
  },
  {
    key: "Vary",
    value: "Cookie",
  },
];

const config: NextConfig = {
  serverExternalPackages: ["pg", "pdfkit"],
  poweredByHeader: false,
  reactStrictMode: true,
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          {
            key: "Content-Security-Policy",
            value: cspHeader,
          },
          {
            key: "Strict-Transport-Security",
            value: "max-age=31536000; includeSubDomains; preload",
          },
          {
            key: "X-Frame-Options",
            value: "DENY",
          },
          {
            key: "X-Content-Type-Options",
            value: "nosniff",
          },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
        ],
      },
      {
        source: "/sw.js",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=0, must-revalidate",
          },
        ],
      },
      {
        source: "/api/:path*",
        headers: PRIVATE_NO_STORE_HEADERS,
      },
      {
        source: "/dashboard",
        headers: PRIVATE_NO_STORE_HEADERS,
      },
      {
        source: "/tanks/:path*",
        headers: PRIVATE_NO_STORE_HEADERS,
      },
      {
        source: "/analytics/:path*",
        headers: PRIVATE_NO_STORE_HEADERS,
      },
      {
        source: "/alerts/:path*",
        headers: PRIVATE_NO_STORE_HEADERS,
      },
      {
        source: "/settings/:path*",
        headers: PRIVATE_NO_STORE_HEADERS,
      },
      {
        source: "/admin/:path*",
        headers: PRIVATE_NO_STORE_HEADERS,
      },
      {
        source: "/about",
        headers: PRIVATE_NO_STORE_HEADERS,
      },
      {
        source: "/kiosk",
        headers: PRIVATE_NO_STORE_HEADERS,
      },
    ];
  },
};

export default config;
