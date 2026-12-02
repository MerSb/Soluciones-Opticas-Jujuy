import { describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";

describe("GET /api/branches", () => {
  it("returns the seeded branch — the store's one pickup point (RF-03)", async () => {
    const app = createApp();
    const response = await request(app).get("/api/branches");
    expect(response.status).toBe(200);
    const seeded = response.body.data.find(
      (branch: { id: string }) => branch.id === "00000000-0000-0000-0000-000000000001",
    );
    expect(seeded).toMatchObject({
      name: "Soluciones Ópticas",
      address: "Alvear 732, San Salvador de Jujuy, Jujuy",
    });
    const names = response.body.data.map((branch: { name: string }) => branch.name);
    expect(names).not.toContain("Sucursal Norte");
  });

  it("exposes each branch id so checkout can pick a pickup branch", async () => {
    const response = await request(createApp()).get("/api/branches");
    for (const branch of response.body.data as { id: string }[]) {
      expect(branch.id).toMatch(/^[0-9a-f-]{36}$/);
    }
  });
});
