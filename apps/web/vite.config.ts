import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { prerenderHeads } from "./scripts/prerender-heads";

// Build identity (docs/IDENTIFICACION_DEPLOY.md). Vercel sets the commit;
// anywhere else it stays "unknown". Referenced only by the lazy admin
// diagnostics page, so it never reaches public chunks or the HTML.
const sha = (process.env.VERCEL_GIT_COMMIT_SHA ?? "").trim().toLowerCase();
const webBuildSha = /^[0-9a-f]{40}$/.test(sha) ? sha : "unknown";

// Use the platform's build identity for API isolation and analytics.
// Vitest supplies its own environment cases.
export default defineConfig(({ command, mode }) => {
  const vercelEnv =
    command === "build" && process.env.VERCEL === "1"
      ? process.env.VERCEL_ENV === "production"
        ? "production"
        : "preview"
      : "development";

  return {
    define: {
      __WEB_BUILD_SHA__: JSON.stringify(webBuildSha),
      ...(mode === "test" ? {} : { "import.meta.env.VITE_VERCEL_ENV": JSON.stringify(vercelEnv) }),
    },
    plugins: [react(), tailwindcss(), prerenderHeads(vercelEnv)],
    test: {
      environment: "jsdom",
      setupFiles: ["./test/setup.ts"],
    },
  };
});
