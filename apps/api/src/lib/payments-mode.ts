import { env } from "./env.js";

// PAYMENTS_MODE as one question (lib/runtime-safety.ts checks it at
// startup). Kept out of payment-provider.service.ts so the webhook can ask
// it even where tests replace that service with a fake.
//
// The variables alone are not enough: payments also need this process to
// have passed the startup barrier. Only server.ts records that, after
// runtimeSafetyProblems() found nothing. A script, worker or any other
// entry point that loads the payment code without going through server.ts
// gets "not configured" — no Mercado Pago order is created and no webhook
// is processed.
let startupSafetyPassed = false;

/** Called once by server.ts, only after the startup barrier passed. */
export function recordStartupSafetyPassed(): void {
  startupSafetyPassed = true;
}

// Barrier C6 (docs/PRUEBAS_MERCADOPAGO_AISLADO.md): a signed notification
// that says live_mode=true while this process runs PAYMENTS_MODE=test means
// a production Mercado Pago application is talking to the test environment.
// Payments stop here (no checkout, no webhook processing) until a human
// looks and restarts the process.
let liveModeBreakerTripped = false;

export function tripLiveModeBreaker(): void {
  liveModeBreakerTripped = true;
}

export function isLiveModeBreakerTripped(): boolean {
  return liveModeBreakerTripped;
}

/** Tests only. */
export function resetLiveModeBreakerForTests(): void {
  liveModeBreakerTripped = false;
}

export function isPaymentsEnabled(): boolean {
  return env.PAYMENTS_MODE !== "off" && startupSafetyPassed && !liveModeBreakerTripped;
}
