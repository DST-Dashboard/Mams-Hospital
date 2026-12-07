import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "@fontsource-variable/inter";
import "@fontsource/merriweather";
import "@fontsource-variable/schibsted-grotesk";
import "@/styles/globals.css";
import "@/styles/print.css";
import { ToastProvider } from "@/components/ui/Toast";

export const metadata: Metadata = {
  title: {
    default: "Overhead Tank Management System | MAMS Hospital",
    template: "%s · MAMS Hospital",
  },
  description:
    "Real-time rooftop water monitoring for MAMS Hospital Overhead Tank Management System",
  icons: {
    icon: "/assets/mams-logo.png",
    apple: "/assets/mams-logo.png",
  },
  manifest: "/manifest.webmanifest",
  robots: { index: false },
};

export const viewport: Viewport = {
  themeColor: "#003b6d", // --brand-800 per spec §6.2
  width: "device-width",
  initialScale: 1,
};

// Pre-paint theme bootstrap script: defaults to light per Override O1
const BOOTSTRAP_SCRIPT = `
  try {
    var theme = localStorage.getItem("theme") || localStorage.getItem("ohtms:theme") || "light";
    document.documentElement.dataset.theme = theme;
    var size = localStorage.getItem("ohtms:text-size");
    if (size) {
      document.documentElement.dataset.textSize = size;
    }
  } catch (e) {}
`;

// Safe cleanup of legacy OHTMS service worker & caches, plus one-shot stale-chunk recovery
const CLIENT_RECOVERY_SCRIPT = `
  (function() {
    try {
      if ('serviceWorker' in navigator && typeof navigator.serviceWorker.getRegistrations === 'function') {
        navigator.serviceWorker.getRegistrations().then(function(regs) {
          regs.forEach(function(reg) {
            var worker = reg.active || reg.waiting || reg.installing;
            var scriptURL = worker && worker.scriptURL ? worker.scriptURL : '';
            if (!scriptURL || (scriptURL.indexOf(window.location.origin) === 0 && /\\/sw\\.js(\\?.*)?$/.test(scriptURL))) {
              reg.unregister().catch(function() {});
            }
          });
        }).catch(function() {});
      }

      if ('caches' in window && typeof caches.keys === 'function') {
        caches.keys().then(function(keys) {
          keys.forEach(function(key) {
            if (key.indexOf('ohtms-') === 0) {
              caches.delete(key).catch(function() {});
            }
          });
        }).catch(function() {});
      }
    } catch (e) {}

    try {
      var RELOAD_KEY = 'ohtms:chunk-reload-ts';
      var triggerChunkReload = function(reason) {
        try {
          var now = Date.now();
          var last = Number(sessionStorage.getItem(RELOAD_KEY) || '0');
          if (!last || now - last > 30000) {
            sessionStorage.setItem(RELOAD_KEY, String(now));
            console.warn('[ohtms] Recovering from stale deployment asset:', reason);
            window.location.reload();
          }
        } catch (e) {}
      };

      window.addEventListener('error', function(event) {
        var target = event && event.target;
        if (target && (target.tagName === 'SCRIPT' || target.tagName === 'LINK')) {
          var src = target.src || target.href || '';
          if (src.indexOf('/_next/static/') !== -1) {
            triggerChunkReload(src);
          }
        } else if (event && event.message && /ChunkLoadError|Loading chunk .* failed/i.test(event.message)) {
          triggerChunkReload(event.message);
        }
      }, true);

      window.addEventListener('unhandledrejection', function(event) {
        var msg = event && event.reason ? String(event.reason.message || event.reason) : '';
        if (/ChunkLoadError|Loading chunk .* failed|Failed to fetch dynamically imported module/i.test(msg)) {
          triggerChunkReload(msg);
        }
      });
    } catch (e) {}
  })();
`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-theme="light" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: BOOTSTRAP_SCRIPT }} />
      </head>
      <body>
        <ToastProvider>
          {children}
        </ToastProvider>

        <script dangerouslySetInnerHTML={{ __html: CLIENT_RECOVERY_SCRIPT }} />
      </body>
    </html>
  );
}
