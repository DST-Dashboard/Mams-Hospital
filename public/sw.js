// OHTMS Kill-Switch Service Worker
// Safely clears only MAMS/OHTMS caches and unregisters itself so browsers
// with a previously installed worker never serve stale or redirected /dashboard responses.

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      try {
        if (typeof caches !== "undefined") {
          const keys = await caches.keys();
          await Promise.all(
            keys
              .filter((key) => key.startsWith("ohtms-"))
              .map((key) => caches.delete(key))
          );
        }
      } catch {
        // Ignore cache cleanup errors
      }

      try {
        await self.registration.unregister();
      } catch {
        // Ignore unregister errors
      }

      try {
        const clients = await self.clients.matchAll({ type: "window" });
        for (const client of clients) {
          client.postMessage({ type: "OHTMS_SW_UNREGISTERED" });
        }
      } catch {
        // Ignore client messaging errors
      }
    })()
  );
});
