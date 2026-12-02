import { afterEach, describe, expect, it, vi } from "vitest";
import { effectiveOnlineOrders } from "../../src/lib/online-orders.js";

// RF-18 (ADR-0038): the precedence of the three layers, and the two
// environment variables around it.
const CLOSED_ENV = { env: "off", breakerTripped: false } as const;
const OPEN_ENV = { env: "on", breakerTripped: false } as const;

describe("effectiveOnlineOrders", () => {
  it("opens only when the environment is on, the barrier is quiet and the row is not paused", () => {
    expect(effectiveOnlineOrders({ paused: false }, OPEN_ENV)).toEqual({
      open: true,
      lockedBy: null,
    });
  });

  it("the environment wins over everything", () => {
    for (const row of [{ paused: false }, { paused: true }, null]) {
      expect(effectiveOnlineOrders(row, { env: "off", breakerTripped: true })).toEqual({
        open: false,
        lockedBy: "ENV_LOCK",
      });
      expect(effectiveOnlineOrders(row, CLOSED_ENV).lockedBy).toBe("ENV_LOCK");
    }
  });

  it("barrier C6 comes second, whatever the row says", () => {
    for (const row of [{ paused: false }, { paused: true }, null]) {
      expect(effectiveOnlineOrders(row, { env: "on", breakerTripped: true })).toEqual({
        open: false,
        lockedBy: "SAFETY_BREAKER",
      });
    }
  });

  it("a paused or missing row closes (fail-closed), third", () => {
    expect(effectiveOnlineOrders({ paused: true }, OPEN_ENV)).toEqual({
      open: false,
      lockedBy: "ADMIN_PAUSED",
    });
    expect(effectiveOnlineOrders(null, OPEN_ENV)).toEqual({
      open: false,
      lockedBy: "ADMIN_PAUSED",
    });
  });
});

describe("ONLINE_ORDERS and TRUST_PROXY in the environment", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
    vi.resetModules();
  });

  async function parse(overrides: Record<string, string | undefined>) {
    process.env = { ...saved, ...overrides };
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined) delete process.env[key];
    }
    vi.resetModules();
    return (await import("../../src/lib/env.js")).env;
  }

  it("17) ONLINE_ORDERS defaults to off and accepts only off or on", async () => {
    expect((await parse({ ONLINE_ORDERS: undefined })).ONLINE_ORDERS).toBe("off");
    expect((await parse({ ONLINE_ORDERS: "on" })).ONLINE_ORDERS).toBe("on");
    for (const bad of ["true", "ON", "1", "", "yes"]) {
      await expect(parse({ ONLINE_ORDERS: bad })).rejects.toThrow();
    }
  });

  it("TRUST_PROXY defaults to false and accepts only false or 1 to 3 hops", async () => {
    expect((await parse({ TRUST_PROXY: undefined })).TRUST_PROXY).toBe(false);
    expect((await parse({ TRUST_PROXY: "false" })).TRUST_PROXY).toBe(false);
    expect((await parse({ TRUST_PROXY: "1" })).TRUST_PROXY).toBe(1);
    expect((await parse({ TRUST_PROXY: "3" })).TRUST_PROXY).toBe(3);
    for (const bad of ["true", "0", "4", "1,2", "loopback", "10.0.0.1", " 1"]) {
      await expect(parse({ TRUST_PROXY: bad })).rejects.toThrow();
    }
  });
});
