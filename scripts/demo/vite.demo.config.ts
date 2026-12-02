// LOCAL DEMO ONLY (docs/DEMO_LOCAL.md): the web's own Vite config, served by
// the dev server without a file watcher (this machine's watcher limit makes
// `vite` fail with ENOSPC otherwise). The dev server is what enables the
// simulated-checkout redirect and the fictitious photos (import.meta.env.DEV).
//
// Canonical URL (RF-10): http://127.0.0.1:5180 (or DEMO_WEB_PORT). Any other host name for the
// same server (localhost:5180) is redirected there, because the guest's
// order access lives in sessionStorage, which is per origin: an order
// created on localhost could not be opened after Mercado Pago returns the
// buyer to 127.0.0.1 (PUBLIC_WEB_URL).
import { defineConfig, mergeConfig, type Plugin } from "vite";
import base from "../../apps/web/vite.config";

// DEMO_WEB_PORT lets an isolated demo run beside the default one (default 5180).
const PORT = Number(process.env.DEMO_WEB_PORT ?? 5180);
const CANONICAL = `http://127.0.0.1:${PORT}`;

const canonicalHost: Plugin = {
  name: "demo-canonical-host",
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      if (req.headers.host && req.headers.host !== `127.0.0.1:${PORT}`) {
        res.statusCode = 308;
        res.setHeader("Location", `${CANONICAL}${req.url ?? "/"}`);
        res.end();
        return;
      }
      next();
    });
  },
};

// The web config is a function of {command, mode} since the Preview isolation
// change: resolve it first, then merge the demo's own server settings.
export default defineConfig(async (env) =>
  mergeConfig(typeof base === "function" ? await base(env) : base, {
    plugins: [canonicalHost],
    server: { watch: null, port: PORT, strictPort: true, host: "127.0.0.1" },
  }),
);
