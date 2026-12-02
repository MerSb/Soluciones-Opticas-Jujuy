// LOCAL DEMO / QA ONLY (docs/DEMO_LOCAL.md): loaded with `node --import` into
// the API process. Every request to api.mercadopago.com goes to a simulated
// Mercado Pago on 127.0.0.1 instead — the real one is never contacted.
// Refuses to load unless the process is a local development run.
//
// No defaults, on purpose (a default once sent QA orders to someone else's
// demo). Both are REQUIRED or the process aborts at startup:
//   FAKE_MP_ORIGIN             http://127.0.0.1:<port> of the simulator to use
//   FAKE_MP_EXPECTED_INSTANCE  the FAKE_MP_INSTANCE_ID that simulator was
//                              started with
// Before the first call (and again on every response) the simulator must
// identify itself with exactly that instance; otherwise the call fails
// closed, before the order is sent.

if (process.env.NODE_ENV === "production" || process.env.SANDBOX_MODE === "on") {
  throw new Error("fake-mercadopago-preload is for the local demo only.");
}

const INSTANCE_HEADER = "x-fake-mp-instance";
const origin = process.env.FAKE_MP_ORIGIN;
const expected = process.env.FAKE_MP_EXPECTED_INSTANCE;
if (!origin || !expected) {
  throw new Error(
    "fake-mercadopago-preload: FAKE_MP_ORIGIN and FAKE_MP_EXPECTED_INSTANCE are required " +
      "(no default simulator: refusing to start).",
  );
}
let target;
try {
  const parsed = new URL(origin);
  if (
    parsed.protocol !== "http:" ||
    parsed.username ||
    parsed.password ||
    !["127.0.0.1", "localhost"].includes(parsed.hostname)
  ) {
    throw new Error("not local");
  }
  target = parsed.origin;
} catch {
  throw new Error("fake-mercadopago-preload: FAKE_MP_ORIGIN must be http://127.0.0.1:<port>.");
}

const realFetch = globalThis.fetch;
const mismatch = (got) =>
  new Error(
    `fake-mercadopago-preload: the simulator at ${target} is instance "${got ?? "unknown"}", ` +
      `not the expected "${expected}". Nothing was sent.`,
  );
const unexpectedAnswer = (got) =>
  new Error(
    `fake-mercadopago-preload: the request reached the local simulator, but the answer came from ` +
      `an unexpected instance ("${got ?? "unknown"}", expected "${expected}"). The answer is discarded.`,
  );

async function assertIdentity() {
  let response;
  try {
    response = await realFetch(`${target}/__identity`, { redirect: "error" });
  } catch {
    throw new Error(
      `fake-mercadopago-preload: no simulator answers at ${target}. Nothing was sent.`,
    );
  }
  const got = response.headers.get(INSTANCE_HEADER);
  if (got !== expected) throw mismatch(got);
}

globalThis.fetch = async (input, init) => {
  const raw = typeof input === "string" || input instanceof URL ? String(input) : input.url;
  const url = new URL(raw);
  const host = url.hostname.replace(/\.$/, "");
  if (host === "api.mercadopago.com") {
    await assertIdentity();
    const response = await realFetch(`${target}${url.pathname}${url.search}`, {
      ...init,
      redirect: "error",
    });
    const got = response.headers.get(INSTANCE_HEADER);
    if (got !== expected) throw unexpectedAnswer(got);
    return response;
  }
  if (host.endsWith("mercadopago.com") || host.endsWith("mercadopago.com.ar")) {
    throw new TypeError("Blocked: the local demo never contacts Mercado Pago.");
  }
  return realFetch(input, init);
};
console.info(`[fake-mp] api.mercadopago.com → ${target} (instancia ${expected})`);
