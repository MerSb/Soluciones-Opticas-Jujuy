import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const root = path.resolve(fileURLToPath(import.meta.url), "../../../../..");
const SERVER = path.join(root, "scripts/demo/fake-mercadopago-server.mjs");
const PRELOAD = path.join(root, "scripts/demo/fake-mercadopago-preload.mjs");

const children: ChildProcess[] = [];
const servers: Server[] = [];
afterAll(async () => {
  for (const child of children) child.kill();
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
});

interface Simulator {
  origin: string;
  instance: string;
}

/** The real simulator on an ephemeral port. */
function startSimulator(instance: string): Promise<Simulator> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SERVER], {
      env: {
        PATH: process.env.PATH,
        FAKE_MP_PORT: "0",
        FAKE_MP_INSTANCE_ID: instance,
        FAKE_MP_WEBHOOK_URL: "http://127.0.0.1:9/webhook",
        FAKE_MP_WEBHOOK_SECRET: "test-secret",
      },
    });
    children.push(child);
    child.on("error", reject);
    child.on("exit", (code) => reject(new Error(`simulator exited ${code}`)));
    let out = "";
    child.stdout.on("data", (chunk) => {
      out += chunk;
      const match = /en (http:\/\/127\.0\.0\.1:\d+)/.exec(out);
      if (match) resolve({ origin: match[1]!, instance });
    });
  });
}

/** A fake "demo" that only counts what reaches it and claims some identity. */
async function startCountingServer(instance: string) {
  const state = { requests: 0 };
  const server = createServer((req, res) => {
    if (req.url !== "/__identity") state.requests += 1;
    res.setHeader("x-fake-mp-instance", instance);
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return { origin: `http://127.0.0.1:${port}`, state };
}

const ORDER = JSON.stringify({
  total_amount: "100.00",
  items: [{ quantity: 1, unit_price: "100.00" }],
  external_reference: "t",
  transactions: { payments: [{ amount: "100.00" }] },
  config: {
    online: { success_url: "http://x/s", failure_url: "http://x/f", pending_url: "http://x/p" },
  },
});
const CALL = `
fetch("https://api.mercadopago.com/v1/orders", {
  method: "POST",
  headers: { "content-type": "application/json", "x-idempotency-key": "k-" + Math.random() },
  body: process.env.ORDER_BODY,
}).then(async (r) => console.log("OK " + r.status + " " + (await r.text())),
  (e) => { console.log("ERR " + e.message); process.exit(3); });`;

/** Runs one Mercado Pago call in a Node process with the preload, like the API.
 * Asynchronous: the test process also hosts some of the servers it talks to. */
function callThroughPreload(env: Record<string, string | undefined>) {
  return run(["--import", PRELOAD, "-e", CALL], { ORDER_BODY: ORDER, ...env });
}

function run(args: string[], env: Record<string, string | undefined>) {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(process.execPath, args, { env: { PATH: process.env.PATH, ...env } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => (stderr += c));
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

const orderIds = async (sim: Simulator) => {
  const html = await (await fetch(`${sim.origin}/panel`)).text();
  return [...new Set(html.match(/ORD[A-Z0-9]+/g) ?? [])];
};

describe("fake Mercado Pago: simulator isolation", () => {
  it("the preload has no default: without the simulator URL it aborts at startup", async () => {
    const result = await callThroughPreload({ FAKE_MP_EXPECTED_INSTANCE: "qa-aaaaaaaa" });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("FAKE_MP_ORIGIN and FAKE_MP_EXPECTED_INSTANCE are required");
    expect(result.stdout).not.toContain("OK");
  });

  it("the preload aborts without the expected instance too", async () => {
    const result = await callThroughPreload({ FAKE_MP_ORIGIN: "http://127.0.0.1:1" });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("are required");
  });

  it("the simulator refuses to start without an instance id", async () => {
    const result = await run([SERVER], {
      FAKE_MP_WEBHOOK_URL: "http://x",
      FAKE_MP_WEBHOOK_SECRET: "s",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("FAKE_MP_INSTANCE_ID is required");
  });

  it("a simulator with another identity receives nothing (fails closed)", async () => {
    const other = await startCountingServer("demo-someoneelse");
    const result = await callThroughPreload({
      FAKE_MP_ORIGIN: other.origin,
      FAKE_MP_EXPECTED_INSTANCE: "qa-expected1",
    });
    expect(result.status).toBe(3);
    expect(result.stdout).toContain("ERR");
    expect(result.stdout).toContain("not the expected");
    expect(other.state.requests).toBe(0);
  });

  it("a simulator that does not identify itself receives nothing", async () => {
    const silent = createServer((_req, res) => res.end("{}"));
    servers.push(silent);
    await new Promise<void>((r) => silent.listen(0, "127.0.0.1", r));
    const origin = `http://127.0.0.1:${(silent.address() as { port: number }).port}`;
    const result = await callThroughPreload({
      FAKE_MP_ORIGIN: origin,
      FAKE_MP_EXPECTED_INSTANCE: "qa-expected1",
    });
    expect(result.status).toBe(3);
  });

  it("the right identity works, and ids carry the instance prefix", async () => {
    const qa = await startSimulator("qa-0123456789");
    const result = await callThroughPreload({
      FAKE_MP_ORIGIN: qa.origin,
      FAKE_MP_EXPECTED_INSTANCE: qa.instance,
    });
    expect(result.status).toBe(0);
    const body = JSON.parse(
      result.stdout
        .replace(/^OK \d+ /m, "")
        .trim()
        .split("\n")
        .pop()!,
    );
    expect(body.id).toMatch(/^ORDQA012345/);
    const identity = await fetch(`${qa.origin}/__identity`);
    expect(identity.headers.get("x-fake-mp-instance")).toBe("qa-0123456789");
  });

  it("ids of two runs never collide in shape", async () => {
    const a = await startSimulator("run-aaaaaaaa");
    const b = await startSimulator("run-bbbbbbbb");
    const call = (s: Simulator) =>
      callThroughPreload({ FAKE_MP_ORIGIN: s.origin, FAKE_MP_EXPECTED_INSTANCE: s.instance });
    const idA = /"id":"(ORD[A-Z0-9]+)"/.exec((await call(a)).stdout)![1]!;
    const idB = /"id":"(ORD[A-Z0-9]+)"/.exec((await call(b)).stdout)![1]!;
    expect(idA.startsWith("ORDRUNAAAAA")).toBe(true);
    expect(idB.startsWith("ORDRUNBBBBB")).toBe(true);
  });

  it("a process configured for QA never sends to the demo, even if pointed at it", async () => {
    const demo = await startSimulator("demo-d3m0d3m0");
    const qa = await startSimulator("qa-q4q4q4q4");

    // Correct configuration: the order lands on QA only.
    const good = await callThroughPreload({
      FAKE_MP_ORIGIN: qa.origin,
      FAKE_MP_EXPECTED_INSTANCE: qa.instance,
    });
    expect(good.status).toBe(0);
    expect(await orderIds(qa)).toHaveLength(1);
    expect(await orderIds(demo)).toHaveLength(0);

    // Wrong URL (the demo's) with QA's expected identity: refused, demo untouched.
    const wrong = await callThroughPreload({
      FAKE_MP_ORIGIN: demo.origin,
      FAKE_MP_EXPECTED_INSTANCE: qa.instance,
    });
    expect(wrong.status).toBe(3);
    expect(await orderIds(demo)).toHaveLength(0);
    expect(await orderIds(qa)).toHaveLength(1);
  });

  it.each([
    "https://127.0.0.1:3101",
    "http://10.0.0.1:3101",
    "http://127.0.0.1.nip.io:3101",
    "http://127.0.0.1@evil.example:3101",
    "http://user:pw@127.0.0.1:3101",
  ])("rejects the non-local origin %s", async (origin) => {
    const result = await callThroughPreload({
      FAKE_MP_ORIGIN: origin,
      FAKE_MP_EXPECTED_INSTANCE: "qa-expected1",
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("FAKE_MP_ORIGIN must be http://127.0.0.1");
    expect(result.stdout).not.toContain("OK");
  });

  it.each([{ NODE_ENV: "production" }, { SANDBOX_MODE: "on" }])(
    "the preload refuses to load with %o",
    async (extra) => {
      const result = await callThroughPreload({
        FAKE_MP_ORIGIN: "http://127.0.0.1:1",
        FAKE_MP_EXPECTED_INSTANCE: "qa-expected1",
        ...extra,
      });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("is for the local demo only");
      expect(result.stdout).not.toContain("OK");
    },
  );

  it.each([
    "https://api.mercadopago.com.ar/v1/orders",
    "https://www.mercadopago.com./x",
    "https://auth.mercadopago.com.ar./x",
    "https://sandbox.mercadopago.com/x",
  ])("blocks other Mercado Pago host %s without sending anything", async (url) => {
    const counting = await startCountingServer("qa-expected1");
    const script = `fetch(${JSON.stringify(url)}).then(
      () => console.log("OK"), (e) => { console.log("ERR " + e.message); process.exit(3); });`;
    const result = await run(["--import", PRELOAD, "-e", script], {
      FAKE_MP_ORIGIN: counting.origin,
      FAKE_MP_EXPECTED_INSTANCE: "qa-expected1",
    });
    expect(result.status).toBe(3);
    expect(result.stdout).toContain("Blocked");
    expect(counting.state.requests).toBe(0);
  });

  it("api.mercadopago.com. (trailing dot) is the simulated host, never the real one", async () => {
    const qa = await startSimulator("qa-dotdotdot1");
    const script = `fetch("https://api.mercadopago.com./v1/orders", { method: "POST",
      headers: { "content-type": "application/json", "x-idempotency-key": "k-dot" },
      body: process.env.ORDER_BODY }).then(async (r) => console.log("OK " + r.status),
      (e) => { console.log("ERR " + e.message); process.exit(3); });`;
    const result = await run(["--import", PRELOAD, "-e", script], {
      ORDER_BODY: ORDER,
      FAKE_MP_ORIGIN: qa.origin,
      FAKE_MP_EXPECTED_INSTANCE: qa.instance,
    });
    expect(result.status).toBe(0);
    expect(await orderIds(qa)).toHaveLength(1);
  });

  it("never follows a redirect out of the verified simulator", async () => {
    const sentinel = await startCountingServer("redirect-sentinel");
    const simulator = createServer((req, res) => {
      res.setHeader("x-fake-mp-instance", "qa-expected1");
      if (req.url !== "/__identity") {
        res.statusCode = 307;
        res.setHeader("location", `${sentinel.origin}/unexpected`);
      }
      res.end("{}");
    });
    servers.push(simulator);
    await new Promise<void>((resolve) => simulator.listen(0, "127.0.0.1", resolve));
    const port = (simulator.address() as { port: number }).port;
    const result = await callThroughPreload({
      FAKE_MP_ORIGIN: `http://127.0.0.1:${port}`,
      FAKE_MP_EXPECTED_INSTANCE: "qa-expected1",
    });
    expect(result.status).toBe(3);
    expect(sentinel.state.requests).toBe(0);
  });

  it("an answer from an unexpected instance is discarded, with an accurate message", async () => {
    // Identity check passes on /__identity, then the order answer claims another instance.
    let calls = 0;
    const server = createServer((req, res) => {
      res.setHeader("x-fake-mp-instance", req.url === "/__identity" ? "qa-expected1" : "other");
      calls += 1;
      res.end("{}");
    });
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const result = await callThroughPreload({
      FAKE_MP_ORIGIN: origin,
      FAKE_MP_EXPECTED_INSTANCE: "qa-expected1",
    });
    expect(result.status).toBe(3);
    expect(calls).toBe(2);
    expect(result.stdout).toContain("answer came from an unexpected instance");
    expect(result.stdout).toContain("discarded");
    expect(result.stdout).not.toContain("Nothing was sent");
  });
});
