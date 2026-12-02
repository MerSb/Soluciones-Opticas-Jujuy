import { afterEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { Header } from "../src/components/layout/Header";
import { renderWithProviders } from "./test-utils";

// D-2: with an admin logged in the header was 1129 px wide at 1024 px.
// Between lg and xl the «Administración» / «Mi cuenta» links shrink to
// icons; jsdom cannot measure widths, so this checks what it can: both are
// still real links with their names (aria-label), the text is only hidden
// by responsive classes, and the icon is decorative.
afterEach(() => vi.unstubAllGlobals());

describe("Header — admin logueado", () => {
  it("«Administración» y «Mi cuenta» siguen siendo enlaces con nombre y adaptan su ancho", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          id: "a1",
          email: "admin@example.test",
          firstName: "A",
          lastName: "B",
          phone: null,
          role: "ADMIN",
        }),
      }),
    );
    renderWithProviders(<Header />, ["/admin/promotions"]);
    const admin = await screen.findByRole("link", { name: "Administración" });
    const account = screen.getByRole("link", { name: "Mi cuenta" });
    expect(admin).toHaveAttribute("href", "/admin/products");
    expect(account).toHaveAttribute("href", "/account");
    for (const link of [admin, account]) {
      expect(link).toHaveAttribute("title");
      expect(link.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
      expect(link.querySelector("span")?.className).toContain("lg:hidden");
      expect(link.className).toContain("lg:w-11");
    }
  });
});
