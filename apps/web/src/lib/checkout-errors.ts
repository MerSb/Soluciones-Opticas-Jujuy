import { ApiClientError } from "../services/api-client";

// Checkout error copy (Payments V1). Maps the API's stable error codes to
// something a buyer can act on; never shows a stack, SQL or provider
// detail — only our own copy or the API's already-public message.

export interface CheckoutErrorPresentation {
  message: string;
  /** Where the buyer should go to fix it. */
  fix: "cart" | "form" | "retry" | "session";
}

export function presentCheckoutError(error: unknown): CheckoutErrorPresentation {
  if (!(error instanceof ApiClientError)) {
    return {
      message:
        "No pudimos conectarnos. Revisá tu conexión e intentá de nuevo; tu carrito sigue guardado.",
      fix: "retry",
    };
  }
  switch (error.code) {
    case "OUT_OF_STOCK":
      return {
        message:
          "Uno de los productos ya no tiene stock suficiente. Revisá las cantidades de tu carrito.",
        fix: "cart",
      };
    case "CONFLICT":
      return {
        message:
          "Una de las variedades de cristal elegidas ya no está disponible. Revisá el producto en tu carrito.",
        fix: "cart",
      };
    case "NOT_FOUND":
      return {
        message:
          "Uno de los productos de tu carrito ya no está disponible. Quitalo para continuar.",
        fix: "cart",
      };
    // RF-13: a cart line that cannot be bought. With the line's id the
    // checkout marks it instead (lib/cart/cart-problems.ts); this is the
    // fallback. The API's copy is written for buyers.
    case "CART_ITEM_UNAVAILABLE":
    case "VARIANT_PRODUCT_MISMATCH":
    case "PRICE_NOT_AVAILABLE":
    case "LENSES_NOT_SOLD_ONLINE":
      return { message: error.message, fix: "cart" };
    case "DELIVERY_NOT_AVAILABLE":
      return { message: error.message, fix: "form" };
    case "SHIPPING_NOT_COVERED":
      return {
        message:
          "Todavía no hacemos envíos a esa dirección. Podés elegir retiro en el local o revisar la dirección.",
        fix: "form",
      };
    case "PRICE_CHANGED":
      return {
        message:
          "El precio de tu compra cambió. Revisá el nuevo total y confirmalo para continuar.",
        fix: "cart",
      };
    case "ZERO_TOTAL_NOT_SUPPORTED":
      return {
        message:
          "Por ahora no podemos procesar pedidos con total $0. Escribinos y te ayudamos a completar tu compra.",
        fix: "cart",
      };
    case "PAYMENT_METHOD_NOT_AVAILABLE":
      return {
        message: "Ese medio de pago no está disponible por el momento. Elegí otro para continuar.",
        fix: "form",
      };
    case "PAYMENT_METHOD_IS_TRANSFER":
      return {
        message:
          "Este pedido se paga por transferencia bancaria, no con Mercado Pago. Te vamos a contactar para coordinarla.",
        fix: "retry",
      };
    // RF-18: the shop paused online orders. The checkout shows the pause
    // notice (with WhatsApp) instead; this is the fallback copy.
    case "ONLINE_ORDERS_PAUSED":
      return {
        message:
          "Las compras online están pausadas en este momento. Tu carrito quedó guardado; podés consultarnos por WhatsApp.",
        fix: "retry",
      };
    case "UNAUTHENTICATED":
      return {
        message:
          "Tu sesión venció. Volvé a intentar; si continúa, iniciá sesión de nuevo. Tu carrito sigue guardado.",
        fix: "session",
      };
    case "RATE_LIMITED":
      return {
        message: "Hiciste muchos intentos seguidos. Esperá unos minutos y volvé a intentar.",
        fix: "retry",
      };
    case "VALIDATION_ERROR":
      // The API's validation copy is written for people (Spanish, no
      // internals). Lens/branch rules land here too.
      return { message: error.message, fix: "form" };
    default:
      return {
        message:
          "No pudimos crear tu pedido. Intentá de nuevo en unos minutos; tu carrito sigue guardado.",
        fix: "retry",
      };
  }
}
