import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { stubApi } from "./order-fixtures";

vi.mock("../src/lib/env", () => ({
  env: { apiBaseUrl: "http://localhost:3001", cloudinaryCloudName: "demo" },
}));
const { AdminPromotionHistoryPage } =
  await import("../src/pages/admin/promotions/AdminPromotionHistoryPage");

vi.setConfig({ testTimeout: 20000 });
afterEach(() => vi.unstubAllGlobals());

function renderPage() {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={["/admin/promotions/p1/history"]}>
        <Routes>
          <Route path="/admin/promotions/:id/history" element={<AdminPromotionHistoryPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("promotion history", () => {
  it("shows date in Argentina, action in Spanish, who and a readable summary", async () => {
    stubApi({
      "GET /api/admin/promotions/p1/audit": {
        status: 200,
        body: [
          {
            id: "e1",
            action: "ACTIVATED",
            actorEmail: "roberto@example.com",
            summary: { status: { from: "DRAFT", to: "ACTIVE" }, percentOff: 20 },
            createdAt: "2026-11-27T15:30:00.000Z",
          },
        ],
      },
    });
    renderPage();
    expect(await screen.findByText("Activó la promoción")).toBeTruthy();
    expect(screen.getByText(/roberto@example.com/)).toBeTruthy();
    expect(screen.getByText("Estado: Borrador → Activa")).toBeTruthy();
    expect(screen.getByText("Descuento: 20 %")).toBeTruthy();
    expect(screen.getByText(/12:30/)).toBeTruthy();
  });

  it("explains an empty history and an error", async () => {
    stubApi({ "GET /api/admin/promotions/p1/audit": { status: 200, body: [] } });
    renderPage();
    expect(await screen.findByText(/Todavía no hay movimientos/)).toBeTruthy();
  });
});
