import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import type { CartCheckResponseDto, CartItemProblem } from "@soluciones-opticas/shared";
import { apiPost } from "../../services/api-client";
import type { CartLine } from "./cart";
import { unavailableLines, useMarkedLines } from "./unavailable-lines";
import {
  ANSWER_FRESH_MS,
  PROBLEM_FRESH_MS,
  lastRevalidationAt,
  respectingRateLimit,
  useRevalidationTriggers,
  useSettled,
} from "./quote-freshness";

// RF-13 — which cart lines cannot be bought, before an order is attempted.
// The cart keeps ids in localStorage; they can outlive the catalog rows
// (a variant deleted, a product unpublished, a local database recreated).
// POST /api/checkout/cart-check answers per line, reserving nothing; the
// answer is asked again whenever the cart changes. A failed check blocks
// nothing: the order itself is validated again by the API.

export const CART_CHECK_QUERY_KEY = ["checkout", "cart-check"] as const;

const itemsOf = (lines: CartLine[]) =>
  lines.map((line) => ({
    productSlug: line.productSlug,
    variantId: line.variantId,
    quantity: line.quantity,
  }));

/** Problem per line key: the cart check's, else what the API said when an
 * order was refused (a refusal stays until that line changes — then it is
 * unmarked and the check decides). Lines without a problem are absent. */
export function useCartProblems(lines: CartLine[]): ReadonlyMap<string, CartItemProblem> {
  const { value: items, settled } = useSettled(itemsOf(lines));
  useRevalidationTriggers();
  const query = useQuery({
    queryKey: [...CART_CHECK_QUERY_KEY, items],
    // `startedAt`: when the request STARTED. An answer to a question asked
    // before the buyer looked again (noteRevalidation) says nothing about
    // «now», however late it arrived. It also keeps every answer a distinct
    // object (structural sharing would otherwise hand back an older one).
    queryFn: () => {
      const startedAt = Date.now();
      return respectingRateLimit(() =>
        apiPost<CartCheckResponseDto>("/api/checkout/cart-check", { items }),
      ).then((answer) => ({ ...answer, startedAt }));
    },
    enabled: items.length > 0,
    // Stock may have come back (or run out) since: a line with a problem is
    // asked again on the next visit, tab focus or reconnect once its answer
    // is a few seconds old; a healthy cart is reused for a short while so
    // cart ↔ checkout does not cost a request each time (quote-freshness.ts).
    staleTime: (q) =>
      q.state.data?.lines.some((line) => line.problem) ? PROBLEM_FRESH_MS : ANSWER_FRESH_MS,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    retry: false,
  });
  // Answers about quantities the buyer has already moved away from are not used.
  const check = settled ? query : { data: undefined, dataUpdatedAt: 0 };
  const marked = useMarkedLines();

  // A refusal marked by a failed order stays until the line changes — or until
  // the buyer looks again (enters the cart, returns to the tab, reconnects,
  // presses the button) and the check made after that says the line can be
  // bought: stock came back, the line recovers (its quantity is never touched).
  // The check run right after a refusal does not count: it may not see it.
  // Coming back to the cart with a refusal still marked: ask now, even if the
  // last answer is recent (the refusal is newer than that answer).
  const markedOnEntry = useRef(marked);
  const refetchCheck = query.refetch;
  useEffect(() => {
    if (lines.some((line) => markedOnEntry.current.has(line.variantId))) {
      void refetchCheck({ cancelRefetch: false });
    }
    // Only when the page is entered.
  }, []);
  useEffect(() => {
    if (!check.data) return;
    const asked = lastRevalidationAt();
    check.data.lines.forEach((checked) => {
      if (
        !checked.problem &&
        marked.has(checked.variantId) &&
        asked > unavailableLines.markedAt(checked.variantId) &&
        check.data.startedAt >= asked
      ) {
        unavailableLines.unmark(checked.variantId);
      }
    });
  }, [check.data, check.dataUpdatedAt, marked]);

  const problems = new Map<string, CartItemProblem>();
  lines.forEach((line, index) => {
    const checked = check.data?.lines[index];
    const fresh = checked && checked.variantId === line.variantId ? checked.problem : undefined;
    const problem = fresh ?? marked.get(line.variantId) ?? null;
    if (problem) problems.set(line.key, problem);
  });
  return problems;
}

/** What the buyer reads next to the line, and what they can do. */
export const CART_PROBLEM_COPY: Record<CartItemProblem, string> = {
  VARIANT_UNAVAILABLE:
    "La variante que seleccionaste ya no está disponible. Quitala o elegí otro color en la ficha del producto.",
  PRODUCT_UNAVAILABLE: "Este producto ya no está disponible. Quitalo para continuar.",
  VARIANT_PRODUCT_MISMATCH:
    "Los datos de este producto no coinciden con el catálogo. Quitalo y volvé a agregarlo desde el catálogo.",
  INSUFFICIENT_STOCK: "No hay stock suficiente de esta variante: reducí la cantidad o quitala.",
};

/** A problem that is not about quantity: the line cannot be bought whatever
 * the quantity, so stock texts and the quoted price (0 for a variant that is
 * not there) must not be shown for it. */
export function isBlockingProblem(problem: CartItemProblem | null | undefined): boolean {
  return problem != null && problem !== "INSUFFICIENT_STOCK";
}

/** The checkout's summary of everything wrong in the cart. */
export function cartProblemsMessage(problems: ReadonlyMap<string, CartItemProblem>): string {
  const kinds = new Set(problems.values());
  if (problems.size === 1 && kinds.has("VARIANT_UNAVAILABLE")) {
    return "La variante que seleccionaste ya no está disponible. Revisá este producto en tu carrito para continuar con la compra.";
  }
  if (kinds.size === 1 && kinds.has("INSUFFICIENT_STOCK")) {
    return problems.size === 1
      ? "Uno de los productos ya no tiene stock suficiente. Revisá las cantidades de tu carrito."
      : "Algunos productos ya no tienen stock suficiente. Revisá las cantidades de tu carrito.";
  }
  return problems.size === 1
    ? "Uno de los productos de tu carrito necesita revisión antes de continuar con la compra."
    : `${problems.size} productos de tu carrito necesitan revisión antes de continuar con la compra.`;
}

/** Error codes of a refused order that point at one cart line. */
export function problemFromOrderError(
  code: string,
  details: unknown,
): { variantId: string; problem: CartItemProblem } | null {
  const info = (details ?? {}) as { variantId?: unknown; reason?: unknown };
  if (typeof info.variantId !== "string") return null;
  if (code === "OUT_OF_STOCK") return { variantId: info.variantId, problem: "INSUFFICIENT_STOCK" };
  if (code === "VARIANT_PRODUCT_MISMATCH") {
    return { variantId: info.variantId, problem: "VARIANT_PRODUCT_MISMATCH" };
  }
  if (
    code === "CART_ITEM_UNAVAILABLE" &&
    (info.reason === "PRODUCT_UNAVAILABLE" || info.reason === "VARIANT_UNAVAILABLE")
  ) {
    return { variantId: info.variantId, problem: info.reason };
  }
  return null;
}
