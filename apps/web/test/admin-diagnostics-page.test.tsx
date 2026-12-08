import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { screen } from "@testing-library/react";
import { AdminDiagnosticsPage } from "../src/pages/admin/AdminDiagnosticsPage";
import { renderWithProviders } from "./test-utils";

afterEach(() => vi.unstubAllGlobals());

const SHA = "a".repeat(40);
const BODY = {
  sha: SHA,
  shaSource: "file-unverified",
  builtAt: null,
  dirty: true,
  version: "1.0.0",
  appEnv: "staging",
  nodeEnv: "production",
  sandboxMode: "on",
  paymentsMode: "test",
  arcaMode: "off",
  platformSha: null,
  fileSha: SHA,
  treeVerified: false,
  warnings: ["tree_unverified"],
};

describe("AdminDiagnosticsPage", () => {
  it("shows the web build identity and the API identity with warnings", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => BODY }),
    );
    renderWithProviders(<AdminDiagnosticsPage />);
    expect(screen.getByText("Sitio web (Vercel)")).toBeInTheDocument();
    // Outside Vercel the web constant is "unknown".
    expect(screen.getByText("unknown")).toBeInTheDocument();
    expect(await screen.findByText("file-unverified")).toBeInTheDocument();
    expect(screen.getByText(/no certificado/)).toBeInTheDocument();
  });

  it("the build constant is referenced only by the admin diagnostics page", () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = `${dir}/${entry.name}`;
        if (entry.isDirectory()) walk(path);
        else if (
          /\.(tsx?|html)$/.test(entry.name) &&
          readFileSync(path, "utf8").includes("__WEB_BUILD_SHA__")
        )
          hits.push(path);
      }
    };
    walk(`${process.cwd()}/src`);
    expect(hits.map((h) => h.split("/src/")[1]).sort()).toEqual([
      "pages/admin/AdminDiagnosticsPage.tsx",
      "vite-env.d.ts",
    ]);
    expect(readFileSync(`${process.cwd()}/index.html`, "utf8")).not.toContain("BUILD_SHA");
  });
});
