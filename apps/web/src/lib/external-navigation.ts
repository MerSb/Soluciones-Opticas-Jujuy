// Leaving the site for the payment provider (Payments V1 — D1). The
// checkout URL comes from our API, which already validated it; checking
// again here means a bad response can never turn into an open redirect.

export function isTrustedCheckoutUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && /(^|\.)mercadopago\.com(\.[a-z]{2})?$/.test(url.hostname);
  } catch {
    return false;
  }
}

/** An object (not a bare function) so tests can observe the navigation
 * without jsdom attempting it. */
export const externalNavigation = {
  assign(url: string): void {
    window.location.assign(toLocalDemoCheckout(url));
  },
};

/** LOCAL DEMO ONLY (docs/DEMO_LOCAL.md): on the Vite dev server, with
 * VITE_DEMO_MP_CHECKOUT_ORIGIN set, a trusted Mercado Pago checkout URL is
 * sent to the local simulated checkout instead. `import.meta.env.DEV` is the
 * literal `false` in every production build, so this branch — and the
 * variable — do not exist in what is deployed (checked by `npm run build:web`
 * + grep in the demo script). */
export function toLocalDemoCheckout(url: string): string {
  if (import.meta.env.DEV && import.meta.env.VITE_DEMO_MP_CHECKOUT_ORIGIN) {
    const target = new URL(url);
    return `${import.meta.env.VITE_DEMO_MP_CHECKOUT_ORIGIN}${target.pathname}${target.search}`;
  }
  return url;
}
