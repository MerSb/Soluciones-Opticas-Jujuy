import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { prisma } from "../../src/lib/prisma.js";
import { createAdminAgent } from "../admin/helpers.js";
import { app, created, resetSwitch, RUN_ID, setUpFixtures, tearDownFixtures } from "./helpers.js";

// RF-18 (ADR-0038): the admin endpoint — permissions, validation, versions,
// no-op, audit trail and the history the screen shows.
let admin: ReturnType<typeof request.agent>;
let adminId: string;
let customer: ReturnType<typeof request.agent>;
let version = 1;
const ADMIN_EMAIL = `rf18-admin-b-${RUN_ID}@example.test`;

const put = (agent: { put: (url: string) => request.Test }, body: unknown) =>
  agent.put("/api/admin/online-sales").send(body as object);
const pauseBody = (extra: Record<string, unknown> = {}) => ({
  paused: true,
  expectedVersion: version,
  confirm: true,
  reasonCode: "PRICE_REVIEW",
  ...extra,
});
const stateRow = () => prisma.onlineSalesState.findUniqueOrThrow({ where: { id: 1 } });

beforeAll(async () => {
  await setUpFixtures("RF18 admin");
  admin = await createAdminAgent(app, ADMIN_EMAIL);
  adminId = (await prisma.user.findUniqueOrThrow({ where: { email: ADMIN_EMAIL } })).id;
  created.users.push(adminId);
  customer = request.agent(app);
  const registered = await customer.post("/api/auth/register").send({
    firstName: "Cliente",
    lastName: "Comun",
    email: `rf18-customer-${RUN_ID}@example.test`,
    password: "password123",
  });
  created.users.push(registered.body.id as string);
});
beforeEach(async () => {
  await resetSwitch();
  await prisma.onlineSalesEvent.deleteMany({ where: { actorUserId: { in: created.users } } });
  version = (await stateRow()).version;
});
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(tearDownFixtures);

describe("RF-18 — permissions and validation", () => {
  it("13) anonymous 401, a customer 403, on both verbs; nothing changes", async () => {
    const anonymous = request(app);
    expect((await anonymous.get("/api/admin/online-sales")).status).toBe(401);
    expect((await put(anonymous, pauseBody())).status).toBe(401);
    expect((await customer.get("/api/admin/online-sales")).status).toBe(403);
    expect((await put(customer, pauseBody())).status).toBe(403);
    expect((await stateRow()).paused).toBe(false);
    expect(
      await prisma.onlineSalesEvent.count({ where: { actorUserId: { in: created.users } } }),
    ).toBe(0);
  });

  it("13) without confirm (missing or false), without reason, with extra keys or a long note: 400", async () => {
    const { confirm: _omit, ...withoutConfirm } = pauseBody();
    for (const body of [
      withoutConfirm,
      pauseBody({ confirm: false }),
      pauseBody({ reasonCode: undefined }),
      pauseBody({ reasonCode: "NOPE" }),
      pauseBody({ note: "x".repeat(201) }),
      pauseBody({ price: 1 }),
      pauseBody({ expectedVersion: 0 }),
    ]) {
      const response = await put(admin, body);
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("VALIDATION_ERROR");
    }
    expect((await stateRow()).paused).toBe(false);
    expect((await stateRow()).version).toBe(version);
  });

  it("13) a stale version is 409 VERSION_CONFLICT and changes nothing", async () => {
    const response = await put(admin, pauseBody({ expectedVersion: version + 5 }));
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("VERSION_CONFLICT");
    expect((await stateRow()).paused).toBe(false);
    expect(await prisma.onlineSalesEvent.count({ where: { actorUserId: adminId } })).toBe(0);
  });

  it("13) the same value is a 200 no-op: no event, same version", async () => {
    const first = await put(admin, pauseBody());
    expect(first.status).toBe(200);
    const events = await prisma.onlineSalesEvent.count({ where: { actorUserId: adminId } });
    const again = await put(admin, pauseBody({ expectedVersion: version + 1, note: "otra vez" }));
    expect(again.status).toBe(200);
    expect(again.body.version).toBe(version + 1);
    expect(again.body.note).toBeNull();
    expect(await prisma.onlineSalesEvent.count({ where: { actorUserId: adminId } })).toBe(events);
    // Resuming when already open: no-op too.
    await put(admin, { paused: false, expectedVersion: version + 1, confirm: true });
    const open = await put(admin, { paused: false, expectedVersion: version + 2, confirm: true });
    expect(open.status).toBe(200);
    expect(open.body.version).toBe(version + 2);
  });
});

describe("RF-18 — audit trail", () => {
  it("14) each change leaves actor, action, reason, version and date, and the screen can read them", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const paused = await put(admin, pauseBody({ note: "  Revisión de precios  " }));
    expect(paused.status).toBe(200);
    expect(paused.body).toMatchObject({
      open: false,
      lockedBy: "ADMIN_PAUSED",
      env: "on",
      adminPaused: true,
      reasonCode: "PRICE_REVIEW",
      note: "Revisión de precios",
      version: version + 1,
    });
    const resumed = await put(admin, {
      paused: false,
      expectedVersion: version + 1,
      confirm: true,
    });
    expect(resumed.status).toBe(200);
    expect(resumed.body).toMatchObject({ open: true, lockedBy: null, reasonCode: null });

    const events = await prisma.onlineSalesEvent.findMany({
      where: { actorUserId: adminId },
      orderBy: { createdAt: "asc" },
    });
    expect(events.map((e) => [e.action, e.reasonCode, e.versionAfter])).toEqual([
      ["PAUSE", "PRICE_REVIEW", version + 1],
      ["RESUME", null, version + 2],
    ]);
    expect(events[0]!.createdAt.getTime()).toBeGreaterThan(Date.now() - 60_000);
    // Only ids and codes in the row and in the log: no email, no name.
    const stored = JSON.stringify(events);
    const logged = info.mock.calls.map((call) => String(call[0])).join("\n");
    for (const personal of [ADMIN_EMAIL, "Admin"]) {
      expect(stored).not.toContain(personal);
      expect(logged).not.toContain(personal);
    }
    // The free-text note stays out of the log.
    expect(logged).not.toContain("Revisión");
    expect(logged).toContain("[online-sales]");

    const state = await admin.get("/api/admin/online-sales");
    expect(state.status).toBe(200);
    expect(state.headers["cache-control"]).toBe("no-store");
    expect(state.body.updatedBy).toEqual({ id: adminId, name: "Admin Test" });
    expect(state.body.history).toHaveLength(2);
    expect(state.body.history[0]).toMatchObject({
      action: "RESUME",
      versionAfter: version + 2,
      actor: { id: adminId, name: "Admin Test" },
    });
    expect(state.body.history[1]).toMatchObject({
      action: "PAUSE",
      reasonCode: "PRICE_REVIEW",
      note: "Revisión de precios",
    });
  });

  it("14) the history shows the last 20 events", async () => {
    await prisma.onlineSalesEvent.createMany({
      data: Array.from({ length: 22 }, (_, i) => ({
        actorUserId: adminId,
        action: i % 2 === 0 ? "PAUSE" : "RESUME",
        reasonCode: i % 2 === 0 ? "OTHER" : null,
        versionAfter: i + 2,
        createdAt: new Date(Date.now() - (30 - i) * 1000),
      })),
    });
    const state = await admin.get("/api/admin/online-sales");
    expect(state.body.history).toHaveLength(20);
    expect(state.body.history[0].versionAfter).toBe(23);
  });
});
