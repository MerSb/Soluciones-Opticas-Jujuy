#!/usr/bin/env node
// LOCAL DEMO ONLY — a simulated Mercado Pago (docs/DEMO_LOCAL.md). Never
// deployed, never reachable from outside 127.0.0.1, no real credentials.
//
// - Answers the Orders API the way the official SDK expects it:
//   POST /v1/orders (idempotent by X-Idempotency-Key), GET /v1/orders/:id
//   (404 order_not_found for unknown ids — also what the startup probe
//   expects).
// - Serves a simulated checkout page at /checkout/v1/redirect?order_id=…
//   with the official test cardholder names as buttons: APRO (approved),
//   OTHE (rejected), CONT (pending), plus «El comprador cancela en Mercado
//   Pago» (CANC: the order is canceled, the buyer returns to the failure
//   URL). Choosing one updates the order, sends a
//   SIGNED webhook to the API exactly like Mercado Pago (x-signature ts/v1
//   over "id:<data.id>;request-id:<x-request-id>;ts:<ts>;"), and returns
//   the buyer to the order's success/failure/pending URL.
// - /panel lists the orders and can simulate, as Roberto would in Mercado
//   Pago's own panel: «Acreditar» / «Rechazar» an order still created or in
//   process, a refund or a chargeback of an approved one, re-send its
//   notification, and (rotulado «Escenario de prueba») «Acreditar un importe
//   distinto» (total − $ 1,00), which the API must leave in review.
//   Nothing is ever automatic.
//
// Env: FAKE_MP_PORT (4610; 0 = ephemeral), FAKE_MP_WEBHOOK_URL (the API webhook),
//      FAKE_MP_WEBHOOK_SECRET (same fictitious value as the API's),
//      FAKE_MP_INSTANCE_ID (REQUIRED, chosen by whoever starts it: 8–64
//      letters/digits/hyphens). It is sent in the x-fake-mp-instance header
//      of every response, served at GET /__identity, and its first 8
//      characters prefix every order/payment id, so one run's ids never
//      look like another's. The preload refuses any simulator whose
//      identity is not the one it expects.

import { createServer } from "node:http";
import { createHmac, randomUUID } from "node:crypto";

const PORT = Number(process.env.FAKE_MP_PORT ?? 4610);
const INSTANCE_ID = process.env.FAKE_MP_INSTANCE_ID ?? "";
if (!/^[A-Za-z0-9-]{8,64}$/.test(INSTANCE_ID)) {
  console.error(
    "FAKE_MP_INSTANCE_ID is required (8-64 letters, digits or hyphens, unique per run).",
  );
  process.exit(1);
}
/** Id prefix: orders and payments of this run carry it. */
const TAG = INSTANCE_ID.replace(/-/g, "").slice(0, 8).toUpperCase();
const WEBHOOK_URL = process.env.FAKE_MP_WEBHOOK_URL;
const SECRET = process.env.FAKE_MP_WEBHOOK_SECRET;
if (!WEBHOOK_URL || !SECRET) {
  console.error("FAKE_MP_WEBHOOK_URL and FAKE_MP_WEBHOOK_SECRET are required.");
  process.exit(1);
}

/** Remote states after which the simulated checkout takes no new payment.
 * A rejected attempt (failed) can still be retried, as in the real one. */
const FINAL_STATES = new Set(["processed", "refunded", "charged_back", "canceled"]);

/** Whole cents, never floats of pesos ("1234.50" → 123450). */
const toCents = (value) => {
  const [whole, frac = ""] = String(value ?? "0").split(".");
  return Number(whole) * 100 + Number((frac + "00").slice(0, 2));
};
const fromCents = (cents) => `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
/** States a pending order can still be resolved from (checkout and panel). */
const OPEN_STATES = new Set(["created", "processing"]);

/** id → order (Orders API shape) */
const lastRejections = [];
const orders = new Map();
/** idempotency key → order id */
const byKey = new Map();
let seq = 0;

const json = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};
const html = (res, body) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Mercado Pago SIMULADO</title>
<style>body{font-family:system-ui,sans-serif;max-width:640px;margin:24px auto;padding:0 16px;color:#1b1b1b}
.banner{background:#fff3cd;border:1px solid #e0b100;padding:10px;border-radius:8px}
button{display:block;width:100%;margin:8px 0;padding:12px;border-radius:8px;border:1px solid #999;font-size:16px;cursor:pointer}
.apro{background:#009ee3;color:#fff;border:0}.small{font-size:13px;color:#555}
table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:6px;text-align:left;font-size:14px}</style>
</head><body>${body}</body></html>`);
};
const readBody = (req) =>
  new Promise((resolve) => {
    let data = "";
    req.on("data", (chunk) => (data += chunk));
    req.on("end", () => resolve(data));
  });
const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

async function notify(order) {
  const requestId = randomUUID();
  const ts = String(Date.now());
  const v1 = createHmac("sha256", SECRET)
    .update(`id:${order.id};request-id:${requestId};ts:${ts};`)
    .digest("hex");
  const url = `${WEBHOOK_URL}?data.id=${encodeURIComponent(order.id)}&type=order`;
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-signature": `ts=${ts},v1=${v1}`,
        "x-request-id": requestId,
      },
      body: JSON.stringify({
        action: `order.${order.status}`,
        api_version: "v1",
        application_id: "0000000000",
        date_created: new Date().toISOString(),
        id: `evt-${randomUUID()}`,
        live_mode: false,
        type: "order",
        user_id: 0,
        data: { id: order.id },
      }),
    });
    console.info(
      `[fake-mp] webhook ${order.id} ${order.status}/${order.status_detail} → ${response.status}`,
    );
  } catch (error) {
    console.error(`[fake-mp] webhook ${order.id} failed: ${error.message}`);
  }
}

function settle(order, outcome) {
  const amount = order.total_amount;
  const payment = (status, detail) => ({
    id: `PAY${TAG}${++seq}`,
    status,
    status_detail: detail,
    amount,
    paid_amount: status === "processed" ? amount : "0.00",
    payment_method: { type: "credit_card", id: "visa" },
  });
  switch (outcome) {
    case "APRO":
      Object.assign(order, {
        status: "processed",
        status_detail: "accredited",
        total_paid_amount: amount,
      });
      order.transactions.payments = [payment("processed", "accredited")];
      return order.config.online.success_url;
    case "OTHE":
      Object.assign(order, { status: "failed", status_detail: "failed" });
      order.transactions.payments = [payment("failed", "rejected_by_issuer")];
      return order.config.online.failure_url;
    case "CONT":
      Object.assign(order, { status: "processing", status_detail: "in_process" });
      order.transactions.payments = [payment("processing", "in_process")];
      return order.config.online.pending_url;
    case "CANC":
      // The buyer left Mercado Pago's checkout: no payment, order canceled.
      Object.assign(order, { status: "canceled", status_detail: "canceled" });
      order.transactions.payments = [];
      return order.config.online.failure_url;
    case "AMOUNT": {
      // Test scenario: credited, but $ 1,00 less than the order's total.
      const short = fromCents(toCents(amount) - 100);
      Object.assign(order, {
        status: "processed",
        status_detail: "accredited",
        total_paid_amount: short,
      });
      order.transactions.payments = [{ ...payment("processed", "accredited"), paid_amount: short }];
      return null;
    }
    case "REFUND":
      Object.assign(order, { status: "refunded", status_detail: "refunded" });
      return null;
    case "CHARGEBACK":
      Object.assign(order, { status: "charged_back", status_detail: "charged_back" });
      return null;
    default:
      return null;
  }
}

// Fictitious product photos for the demo (RF-06): a drawn frame whose
// color follows the words in the public_id (…-negro-1, …-carey-1…).
const FRAME_COLORS = [
  [/negro|black/, "#1b1b1b"],
  [/carey|habano|tortoise/, "#7a4a1d"],
  [/dorado|gold/, "#c9a227"],
  [/plateado|silver/, "#9aa3ad"],
  [/rojo|red/, "#b3122e"],
  [/azul|blue/, "#1f5fa8"],
  [/verde|green/, "#2e7d32"],
];
function demoPhoto(publicId) {
  const id = publicId.toLowerCase();
  const color = FRAME_COLORS.find(([pattern]) => pattern.test(id))?.[1] ?? "#334155";
  const sun = /sol|runner|aviador/.test(id);
  const lens = sun ? `fill="${color}" fill-opacity="0.35"` : 'fill="none"';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800" viewBox="0 0 800 800">
<rect width="800" height="800" fill="#ffffff"/>
<g stroke="${color}" stroke-width="24" stroke-linecap="round" stroke-linejoin="round">
<rect x="110" y="320" width="250" height="160" rx="70" ${lens}/><rect x="440" y="320" width="250" height="160" rx="70" ${lens}/>
<path fill="none" d="M360 360 Q400 325 440 360"/><path fill="none" d="M110 350 L40 300"/><path fill="none" d="M690 350 L760 300"/></g>
<text x="400" y="640" font-family="sans-serif" font-size="30" text-anchor="middle" fill="#94a3b8">FOTO FICTICIA · DEMO</text></svg>`;
}

/** Panel buttons allowed by the order's remote state (a settled order never
 * goes back to being payable; refunds only follow a credited payment). */
function panelButtons(o) {
  const form = (inner) => `<form method="post" action="/panel/${esc(o.id)}">${inner}</form>`;
  const parts = [];
  if (OPEN_STATES.has(o.status)) {
    parts.push(
      '<button name="op" value="APRO">Acreditar</button><button name="op" value="OTHE">Rechazar</button>',
      '<button name="op" value="AMOUNT" title="Acredita total menos $ 1,00">Escenario de prueba: acreditar un importe distinto</button>',
    );
  }
  if (o.status === "processed") {
    parts.push(
      '<button name="op" value="REFUND">Reembolsar</button><button name="op" value="CHARGEBACK">Contracargo</button>',
    );
  }
  parts.push('<button name="op" value="NOTIFY">Reenviar notificación</button>');
  return form(parts.join(""));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  res.setHeader("x-fake-mp-instance", INSTANCE_ID);
  if (req.method === "GET" && url.pathname === "/__identity") {
    return json(res, 200, { simulator: "fake-mercadopago", instance: INSTANCE_ID });
  }

  if (req.method === "GET" && url.pathname.startsWith("/demo-img/")) {
    res.writeHead(200, {
      "content-type": "image/svg+xml",
      "cache-control": "public, max-age=3600",
      "access-control-allow-origin": "*",
    });
    return res.end(demoPhoto(decodeURIComponent(url.pathname.slice("/demo-img/".length))));
  }

  // ── Orders API (called by the API through the preload) ──
  if (req.method === "POST" && url.pathname === "/v1/orders") {
    const key = req.headers["x-idempotency-key"];
    if (!key) return json(res, 400, { errors: [{ code: "idempotency_key_required" }] });
    if (byKey.has(key)) return json(res, 201, orders.get(byKey.get(key)));
    const body = JSON.parse((await readBody(req)) || "{}");
    // Like the real Orders API: what is charged must be what the items add up
    // to. Compared to the cent (cents as integers, never floats of pesos).
    const itemsCents = (body.items ?? []).reduce(
      (sum, i) => sum + toCents(i.unit_price) * Number(i.quantity ?? 1),
      0,
    );
    const totalCents = toCents(body.total_amount);
    console.info(
      `[fake-mp] request total ${body.total_amount} items-sum ${(itemsCents / 100).toFixed(2)} lines ${JSON.stringify(
        (body.items ?? []).map((i) => `${i.quantity}x${i.unit_price}`),
      )}`,
    );
    if (itemsCents !== totalCents) {
      lastRejections.unshift({
        at: new Date().toISOString(),
        total: body.total_amount,
        sum: (itemsCents / 100).toFixed(2),
        items: (body.items ?? []).map((i) => `${i.quantity} × ${i.unit_price}`),
      });
      lastRejections.length = Math.min(lastRejections.length, 20);
      console.error(
        `[fake-mp] REJECTED: items sum ${itemsCents / 100} != total ${body.total_amount}`,
      );
      return json(res, 400, {
        errors: [
          {
            code: "total_amount_mismatch",
            message: "The sum of quantity x unit_price of the items does not match total_amount.",
          },
        ],
      });
    }
    const id = `ORD${TAG}${String(++seq).padStart(6, "0")}${randomUUID().slice(0, 6).toUpperCase()}`;
    const order = {
      id,
      type: "online",
      processing_mode: "manual",
      status: "created",
      status_detail: "created",
      external_reference: body.external_reference,
      total_amount: body.total_amount,
      total_paid_amount: "0.00",
      currency: "ARS",
      items: body.items ?? [],
      config: body.config ?? { online: {} },
      // A trusted-looking Mercado Pago URL: the API and the web only accept
      // those. The web's dev server sends it to this simulator instead
      // (VITE_DEMO_MP_CHECKOUT_ORIGIN).
      checkout_url: `https://www.mercadopago.com.ar/checkout/v1/redirect?order_id=${id}`,
      transactions: { payments: [] },
    };
    orders.set(id, order);
    byKey.set(key, id);
    console.info(
      `[fake-mp] created ${id} total ${order.total_amount} items-sum ${(itemsCents / 100).toFixed(2)}`,
    );
    return json(res, 201, order);
  }
  const get = url.pathname.match(/^\/v1\/orders\/([A-Za-z0-9_-]+)$/);
  if (req.method === "GET" && get) {
    const order = orders.get(get[1]);
    return order
      ? json(res, 200, order)
      : json(res, 404, { errors: [{ code: "order_not_found", message: "Order not found" }] });
  }

  // ── Simulated checkout (the buyer's browser) ──
  if (req.method === "GET" && url.pathname === "/checkout/v1/redirect") {
    const order = orders.get(url.searchParams.get("order_id") ?? "");
    if (!order) return html(res, "<p>Orden inexistente (simulador).</p>");
    if (FINAL_STATES.has(order.status)) {
      // Like the real checkout: a paid order is not paid again (RF-07).
      const back =
        order.status === "canceled"
          ? order.config.online.failure_url
          : order.config.online.success_url;
      return html(
        res,
        `<p class="banner"><strong>Mercado Pago SIMULADO</strong> — demo local.</p>
<h1>Esta orden ya fue procesada</h1><p>Estado: ${esc(order.status)}/${esc(order.status_detail)}.</p>
${back ? `<p><a href="${esc(back)}">Volver a la tienda</a></p>` : ""}`,
      );
    }
    const items = order.items
      .map(
        (i) =>
          `<tr><td>${esc(i.title)}</td><td>${esc(i.quantity)}</td><td>$ ${esc(i.unit_price)}</td></tr>`,
      )
      .join("");
    return html(
      res,
      `<p class="banner"><strong>Mercado Pago SIMULADO</strong> — demo local. No es Mercado Pago, no se cobra nada.</p>
<h1>Total: $ ${esc(order.total_amount)}</h1>
<table><tr><th>Producto</th><th>Cant.</th><th>Precio</th></tr>${items}</table>
<p class="small">Orden ${esc(order.id)} · estado actual: ${esc(order.status)}</p>
<form method="post" action="/checkout/${esc(order.id)}">
<button class="apro" name="outcome" value="APRO">Pagar con tarjeta de prueba — titular APRO (aprobado)</button>
<button name="outcome" value="OTHE">Titular OTHE (rechazado)</button>
<button name="outcome" value="CONT">Titular CONT (pendiente)</button>
<button name="outcome" value="CANC">El comprador cancela en Mercado Pago</button>
</form>`,
    );
  }
  const pay = url.pathname.match(/^\/checkout\/([A-Za-z0-9_-]+)$/);
  if (req.method === "POST" && pay) {
    const order = orders.get(pay[1]);
    const outcome = new URLSearchParams(await readBody(req)).get("outcome");
    if (!order || !["APRO", "OTHE", "CONT", "CANC"].includes(outcome)) return json(res, 400, {});
    // A browser «Atrás» to an already-paid checkout cannot settle it again.
    if (FINAL_STATES.has(order.status)) {
      res.writeHead(303, { location: `/checkout/v1/redirect?order_id=${order.id}` });
      return res.end();
    }
    const back = settle(order, outcome);
    await notify(order);
    res.writeHead(303, { location: back ?? "/panel" });
    return res.end();
  }

  // ── Simulated merchant panel (refund / chargeback / re-notify) ──
  if (req.method === "GET" && url.pathname === "/panel") {
    const rows = [...orders.values()]
      .reverse()
      .map(
        (
          o,
        ) => `<tr><td>${esc(o.id)}</td><td>$ ${esc(o.total_amount)}<br><small>ítems: ${esc((o.items ?? []).map((i) => `${i.quantity}×${i.unit_price}`).join(", "))}</small></td><td>${esc(o.status)}/${esc(o.status_detail)}</td>
<td>${panelButtons(o)}</td></tr>`,
      )
      .join("");
    const rejected = lastRejections
      .map(
        (r) =>
          `<tr><td>${esc(r.at)}</td><td>$ ${esc(r.total)}</td><td>$ ${esc(r.sum)}</td><td>${esc(r.items.join(" | "))}</td></tr>`,
      )
      .join("");
    return html(
      res,
      `<p class="banner"><strong>Panel SIMULADO</strong> — demo local.</p>
<table><tr><th>Orden</th><th>Total</th><th>Estado</th><th></th></tr>${rows}</table>
<h2>Pedidos rechazados (la suma de ítems no coincide con el total)</h2>
<table><tr><th>Cuándo</th><th>Total recibido</th><th>Suma de ítems</th><th>Ítems recibidos</th></tr>${rejected || "<tr><td colspan=4>Ninguno.</td></tr>"}</table>`,
    );
  }
  const op = url.pathname.match(/^\/panel\/([A-Za-z0-9_-]+)$/);
  if (req.method === "POST" && op) {
    const order = orders.get(op[1]);
    const action = new URLSearchParams(await readBody(req)).get("op");
    if (!order) return json(res, 404, {});
    // Only the transitions the panel offers for the current state; anything
    // else is refused (409) and sends nothing.
    const allowed =
      (["APRO", "OTHE", "AMOUNT"].includes(action) && OPEN_STATES.has(order.status)) ||
      (["REFUND", "CHARGEBACK"].includes(action) && order.status === "processed") ||
      action === "NOTIFY";
    if (!allowed) return json(res, 409, { error: "operation_not_allowed_in_this_state" });
    if (action === "AMOUNT" && toCents(order.total_amount) <= 100) {
      return json(res, 409, { error: "total_too_small_for_this_scenario" });
    }
    if (action !== "NOTIFY") settle(order, action);
    await notify(order);
    res.writeHead(303, { location: "/panel" });
    return res.end();
  }

  json(res, 404, { errors: [{ code: "not_found" }] });
});

server.listen(PORT, "127.0.0.1", () =>
  console.info(
    `[fake-mp] Mercado Pago SIMULADO en http://127.0.0.1:${server.address().port} (checkout y /panel), instancia ${INSTANCE_ID}`,
  ),
);
