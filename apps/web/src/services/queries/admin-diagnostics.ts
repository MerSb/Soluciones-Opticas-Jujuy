import { useQuery } from "@tanstack/react-query";
import { apiGet } from "../api-client";

// GET /api/admin/diagnostics/build (ADMIN only, no-store). Fixed vocabulary.
export interface ApiBuildInfo {
  sha: string | null;
  shaSource: string;
  builtAt: string | null;
  dirty: boolean | null;
  version: string;
  appEnv: string;
  nodeEnv: string;
  sandboxMode: string;
  paymentsMode: string;
  arcaMode: string;
  platformSha: string | null;
  fileSha: string | null;
  treeVerified: boolean | null;
  warnings: string[];
}

export function useApiBuildInfoQuery() {
  return useQuery({
    queryKey: ["admin", "diagnostics", "build"] as const,
    queryFn: () => apiGet<ApiBuildInfo>("/api/admin/diagnostics/build"),
  });
}
