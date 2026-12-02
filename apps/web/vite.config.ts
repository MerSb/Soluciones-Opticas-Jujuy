import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { prerenderHeads } from "./scripts/prerender-heads";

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
    define: mode === "test" ? {} : { "import.meta.env.VITE_VERCEL_ENV": JSON.stringify(vercelEnv) },
    plugins: [react(), tailwindcss(), prerenderHeads(vercelEnv)],
    test: {
      environment: "jsdom",
      setupFiles: ["./test/setup.ts"],
    },
  };
});
