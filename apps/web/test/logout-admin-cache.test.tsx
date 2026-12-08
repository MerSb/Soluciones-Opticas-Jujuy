import { afterEach, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

vi.mock("../src/lib/env", () => ({
  env: { apiBaseUrl: "http://localhost:3001", cloudinaryCloudName: "demo" },
}));
const { useLogoutMutation } = await import("../src/services/queries/auth");

afterEach(() => vi.unstubAllGlobals());

// An admin's cached orders, fiscal data, alerts and payment anomalies must not
// stay in memory for whoever uses the device next.
it("logging out removes the cached admin and fiscal queries", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      status: 204,
      headers: new Headers(),
      json: async () => undefined,
    })),
  );
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(["admin", "fiscal", "order", "SOJ-000001"], { taxId: "20111111112" });
  queryClient.setQueryData(["admin", "alerts", "counters"], { unread: 1 });
  queryClient.setQueryData(["admin", "orders", 1], { data: [] });
  queryClient.setQueryData(["products"], { data: "public catalog" });

  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useLogoutMutation(), { wrapper });
  result.current.mutate();
  await waitFor(() => expect(result.current.isSuccess).toBe(true));

  expect(queryClient.getQueryData(["admin", "fiscal", "order", "SOJ-000001"])).toBeUndefined();
  expect(queryClient.getQueryData(["admin", "alerts", "counters"])).toBeUndefined();
  expect(queryClient.getQueryData(["admin", "orders", 1])).toBeUndefined();
  // Public data is not personal and stays.
  expect(queryClient.getQueryData(["products"])).toBeDefined();
});
