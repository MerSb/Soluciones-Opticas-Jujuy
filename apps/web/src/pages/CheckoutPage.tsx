import { CHECKOUT_IVA_CONDITIONS, CONSUMIDOR_FINAL } from "../lib/tax-id";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import type {
  CheckoutOptionsDto,
  CheckoutQuoteDto,
  PaymentMethod,
  PriceChangeDto,
  QuoteLineDto,
} from "@soluciones-opticas/shared";
import { Container } from "../components/ui/Container";
import { SeoHead } from "../components/ui/SeoHead";
import { StatusMessage } from "../components/ui/StatusMessage";
import { FormField } from "../components/forms/FormField";
import { CartLineDetails, CartLinePhoto } from "../components/cart/CartLineSummary";
import { PaymentMethodSelector } from "../components/cart/PaymentMethodSelector";
import { HowToPay } from "../components/cart/HowToPay";
import { BenefitLines } from "../components/cart/QuoteSummary";
import { StockShortage, availableUnits } from "../components/cart/StockShortage";
import { CHECKOUT_QUOTE_QUERY_KEY, useCheckoutQuote } from "../services/queries/pricing";
import { useAvailabilityRefresh } from "../lib/cart/availability";
import { waitText } from "../lib/cart/quote-freshness";
import { OrderIcon } from "../components/orders/OrderIcons";
import { useCart } from "../lib/cart/cart-store";
import { cartActions } from "../lib/cart/cart-store";
import { formatPrice } from "../lib/format-price";
import { ARGENTINE_PROVINCES } from "../lib/argentina-provinces";
import {
  CHECKOUT_FIELD_ORDER,
  EMPTY_CHECKOUT_FORM,
  buildCheckoutInput,
  normalizePhone,
  validateCheckoutForm,
  type CheckoutFormErrors,
  type CheckoutFormValues,
} from "../lib/checkout-form";
import { presentCheckoutError, type CheckoutErrorPresentation } from "../lib/checkout-errors";
import { saveOrderAccessToken } from "../lib/order-access";
import { ensureFreshSession, useCurrentUserQuery } from "../services/queries/auth";
import { CHECKOUT_OPTIONS_QUERY_KEY, useCheckoutOptionsQuery } from "../services/queries/checkout";
import { OnlineOrdersPausedNotice } from "../components/checkout/OnlineOrdersPausedNotice";
import { ApiClientError } from "../services/api-client";
import { useCreateOrderMutation } from "../services/queries/orders";
import { forgetIdempotencyKey, idempotencyKeyFor } from "../lib/checkout-idempotency";
import {
  cartSignatureOf,
  clearCheckoutDraft,
  draftHasData,
  loadCheckoutDraft,
  ownerOf,
  saveCheckoutDraft,
} from "../lib/checkout-draft";
import { unavailableLines } from "../lib/cart/unavailable-lines";
import {
  CART_CHECK_QUERY_KEY,
  CART_PROBLEM_COPY,
  cartProblemsMessage,
  isBlockingProblem,
  problemFromOrderError,
  useCartProblems,
} from "../lib/cart/cart-problems";
import type { CartItemProblem } from "@soluciones-opticas/shared";

// Checkout (Payments V1; RF-01–RF-06). Guest or account — never a forced
// login. Sends only ids, contact data and quantities; the API re-prices
// everything, reserves stock and creates a PENDING_PAYMENT order. The cart
// is emptied only after the order exists: any failure keeps the cart and
// everything typed.
//
// Validation: a field shows its error only after the buyer left it (or
// tried to confirm) — never everything in red on arrival. Confirming with
// missing data scrolls to and focuses the first wrong field.
//
// RF-15: what was typed is a draft (lib/checkout-draft.ts) that survives
// going to the cart and back, «Atrás», and — except the tax id — a reload.
//
// RF-13: a cart line that cannot be bought (gone, of another product, short
// of stock) is named before any order is attempted — nothing is sent or
// reserved until the cart is valid. Each kind of problem has its own box
// (form, cart, connection, session) and leaves once it is fixed.

type Field = keyof CheckoutFormValues;
type User = NonNullable<ReturnType<typeof useCurrentUserQuery>["data"]>;

/** Waits until we know who the buyer is, so a draft is never shown to (or
 * discarded for) the wrong person while the session loads. */
export function CheckoutPage() {
  const currentUser = useCurrentUserQuery();
  if (currentUser.isPending) {
    return (
      <Container className="py-16">
        <SeoHead title="Checkout" />
        <StatusMessage variant="loading" message="Cargando tu pedido…" />
      </Container>
    );
  }
  return <CheckoutForm user={currentUser.data ?? null} />;
}

function CheckoutForm({ user }: { user: User | null }) {
  const cart = useCart();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const options = useCheckoutOptionsQuery();
  const createOrder = useCreateOrderMutation();
  // RF-18: the options say it; a 503 on confirm says it sooner (until the
  // options are read again).
  const [pausedNow, setPausedNow] = useState(false);
  useEffect(() => {
    if (options.data && options.data.onlineOrders?.open !== false) setPausedNow(false);
  }, [options.data, options.dataUpdatedAt]);
  const ordersPaused = options.data?.onlineOrders?.open === false || pausedNow;
  // Paused: the shop may resume while this page stays open (options are fresh
  // for 60 s and the app does not refetch on focus). Read them again when the
  // buyer comes back to the tab or the connection returns, and on request.
  // No interval: those events and the button are enough, and cost nothing
  // while nobody is looking.
  const [retried, setRetried] = useState(false);
  const refetchOptions = options.refetch;
  useEffect(() => {
    if (!ordersPaused) {
      setRetried(false);
      return;
    }
    const again = () => void refetchOptions({ cancelRefetch: false });
    const onVisible = () => {
      if (document.visibilityState === "visible") again();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", again);
    window.addEventListener("online", again);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", again);
      window.removeEventListener("online", again);
    };
  }, [ordersPaused, refetchOptions]);
  const checkedProblems = useCartProblems(cart.lines);
  // RF-14.3 / RF-16: the method chosen decides the benefit; the quote is
  // the API's total for exactly this cart and method.
  const [chosenMethod, setChosenMethod] = useState<PaymentMethod>("MERCADOPAGO");
  const offeredMethods = options.data?.paymentMethods ?? [];
  const paymentMethod: PaymentMethod = offeredMethods.some((m) => m.method === chosenMethod)
    ? chosenMethod
    : "MERCADOPAGO";
  const quoteQuery = useCheckoutQuote(cart.lines, paymentMethod);
  const availability = useAvailabilityRefresh();
  // The query key holds the lines and the method, so `data` always answers
  // exactly the current cart and method. While it is asked again the previous
  // answer may be shown (dimmed) but never confirmed.
  const refreshing = quoteQuery.isFetching;
  const shownQuote = quoteQuery.data ?? null;
  const quote = shownQuote && !refreshing && !quoteQuery.isError ? shownQuote : null;
  const quoteFailed = quoteQuery.isError && !refreshing;
  // Paused: no network, so the total is neither loading nor failed.
  const quotePaused = quoteQuery.fetchStatus === "paused";
  // RF-13 + stock: the cart check's verdict, plus every line the quote says
  // asks for more than what is left (same fix, same box).
  const problems = useMemo(() => {
    const merged = new Map(checkedProblems);
    cart.lines.forEach((line, index) => {
      if (availableUnits(line, shownQuote?.lines[index] ?? null) !== null) {
        merged.set(line.key, merged.get(line.key) ?? "INSUFFICIENT_STOCK");
      }
    });
    return merged as ReadonlyMap<string, CartItemProblem>;
  }, [checkedProblems, cart.lines, shownQuote]);
  const [notice, setNotice] = useState<string | null>(null);
  // A 409 PRICE_CHANGED: the new quote and why. The buyer must confirm the
  // new total explicitly before anything is sent again.
  const [rawPriceChange, setPriceChange] = useState<{
    quote: CheckoutQuoteDto;
    /** Structured reasons (the API's `priceChange`), or null for a legacy answer. */
    structured: PriceChangeDto | null;
    /** Legacy readable texts: shown whole only when there is no `structured`. */
    reasons: string[];
    previousTotal: number;
    /** Cart and method the change was for: another cart is another total. */
    forKey: string;
  } | null>(null);
  const cartBoxRef = useRef<HTMLDivElement>(null);

  const owner = ownerOf(user?.id);
  const signature = cartSignatureOf(cart.lines);
  const priceChange =
    rawPriceChange && rawPriceChange.forKey === `${paymentMethod}|${signature}`
      ? rawPriceChange
      : null;
  const [initialDraft] = useState(() => loadCheckoutDraft(owner));
  // A draft written before RF-12 may hold a phone with separators.
  const [values, setValues] = useState<CheckoutFormValues>(() =>
    initialDraft
      ? { ...initialDraft.values, phone: normalizePhone(initialDraft.values.phone) }
      : EMPTY_CHECKOUT_FORM,
  );
  // RF-12: says so when typed or pasted characters were dropped.
  const [phoneCleaned, setPhoneCleaned] = useState(false);
  // «Actualizamos tu carrito…»: only when the buyer comes back with data
  // already typed and a cart that changed since they last saw this page.
  const [cartChanged] = useState(
    () =>
      initialDraft !== null &&
      draftHasData(initialDraft.values) &&
      initialDraft.cartSignature !== null &&
      initialDraft.cartSignature !== signature,
  );
  const [taxIdDropped, setTaxIdDropped] = useState(initialDraft?.taxIdDropped ?? false);
  const [discarded, setDiscarded] = useState(false);
  const [touched, setTouched] = useState<Partial<Record<Field, boolean>>>({});
  const [triedSubmit, setTriedSubmit] = useState(false);
  const [submitError, setSubmitError] = useState<CheckoutErrorPresentation | null>(null);
  const [focusRequest, setFocusRequest] = useState(0);
  const submitting = useRef(false);
  const completed = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const prefilled = useRef(initialDraft?.prefilled ?? false);

  // Account: prefill only what the account already holds and the buyer
  // can see and edit (never the optical profile). Only empty fields, and
  // only once per draft — a field the buyer emptied stays empty.
  useEffect(() => {
    if (!user || prefilled.current) return;
    prefilled.current = true;
    setValues((current) => ({
      ...current,
      firstName: current.firstName || user.firstName,
      lastName: current.lastName || user.lastName,
      email: current.email || user.email,
      phone: current.phone || normalizePhone(user.phone ?? ""),
    }));
  }, [user]);

  // RF-03: the single enabled pickup branch is chosen for the buyer —
  // derived from the configuration on every render, never copied into the
  // form by an effect (an edit made with older state could undo the copy).
  const branchList = options.data?.pickup.branches ?? [];
  const onlyBranchId = branchList.length === 1 ? branchList[0]!.id : null;
  const effective: CheckoutFormValues = {
    ...values,
    branchId: values.branchId || onlyBranchId || "",
  };
  // Errors are derived from the current values, too: nothing to keep in sync.
  const errors: CheckoutFormErrors = validateCheckoutForm(effective);

  // RF-04: if home delivery is off, pickup is the only method.
  const deliveryEnabled = options.data?.delivery.enabled === true;
  useEffect(() => {
    if (options.data && !deliveryEnabled) {
      setValues((current) =>
        current.deliveryMethod === "PICKUP" ? current : { ...current, deliveryMethod: "PICKUP" },
      );
    }
  }, [options.data, deliveryEnabled]);

  // RF-15: keep the draft up to date (memory + this tab's sessionStorage,
  // minus the tax id). Not after the order exists.
  useEffect(() => {
    if (completed.current) return;
    saveCheckoutDraft({
      owner,
      values,
      prefilled: prefilled.current,
      cartSignature: signature,
      taxIdDropped,
    });
  }, [owner, values, signature, taxIdDropped]);

  // RF-13: an answer about the previous attempt goes once the cart changes.
  useEffect(() => {
    setSubmitError(null);
    setPriceChange(null);
  }, [signature, paymentMethod]);

  // A price change that answers another cart or method (a refusal arriving
  // after the cart moved on) is dropped, not just hidden: it must not come
  // back if the cart returns to that state.
  useEffect(() => {
    if (rawPriceChange && rawPriceChange.forKey !== `${paymentMethod}|${signature}`) {
      setPriceChange(null);
    }
  }, [rawPriceChange, paymentMethod, signature]);

  // RF-02: scroll to the first wrong field and focus it.
  useEffect(() => {
    if (focusRequest === 0) return;
    const first = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    if (!first) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    first.scrollIntoView?.({ block: "center", behavior: reduce ? "auto" : "smooth" });
    first.focus({ preventScroll: true });
  }, [focusRequest]);

  if (cart.lines.length === 0 && !completed.current) {
    return (
      <Container className="py-16">
        <SeoHead title="Checkout" />
        <StatusMessage
          variant="empty"
          heading="No hay productos para comprar"
          message="Tu carrito está vacío. Agregá un producto para iniciar tu pedido."
          action={
            <Link
              to="/products"
              className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-surface hover:bg-primary-dark"
            >
              Ver catálogo
            </Link>
          }
        />
      </Container>
    );
  }

  /** The error shown for a field: only once it was left, or after a
   * confirmation attempt. Recomputed from the current values. */
  const shown = (field: Field) => (touched[field] || triedSubmit ? errors[field] : undefined);

  // Once a field was left (or confirm was tried), its message follows what
  // is typed — it disappears as soon as the value is right.
  function update<K extends Field>(field: K, value: CheckoutFormValues[K]) {
    setValues((current) => ({ ...current, [field]: value }));
    if (field === "billingTaxId") setTaxIdDropped(false);
    setDiscarded(false);
    // RF-13: the last attempt's answer no longer describes what is on screen.
    setSubmitError(null);
  }

  /** «Borrar los datos del formulario»: the buyer discards the draft. */
  function discard() {
    clearCheckoutDraft();
    setValues(EMPTY_CHECKOUT_FORM);
    setTouched({});
    setTriedSubmit(false);
    setTaxIdDropped(false);
    setDiscarded(true);
  }

  function leave(field: Field) {
    setTouched((current) => (current[field] ? current : { ...current, [field]: true }));
  }

  /** Props shared by every text field: value, change, blur and its error. */
  const bind = (field: Field) => ({
    name: field,
    value: values[field] as string,
    error: shown(field),
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => update(field, event.target.value),
    onBlur: () => leave(field),
  });

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    // Double-submit guard (a click racing the disabled state); the API
    // side is idempotent too (Idempotency-Key).
    if (submitting.current) return;
    if (ordersPaused) return;
    setSubmitError(null);
    setTriedSubmit(true);

    if (Object.keys(errors).length > 0) {
      setFocusRequest((n) => n + 1);
      return;
    }
    // Without a current quote there is no total the buyer has seen: say so
    // (never a silent return); the pending total is shown above the button.
    if (!quote || priceChange) {
      if (!priceChange) {
        setNotice(
          quoteFailed || quotePaused
            ? "No pudimos actualizar el total. Revisá tu conexión e intentá de nuevo."
            : "Estamos actualizando el total. Esperá un momento y volvé a confirmar.",
        );
      }
      return;
    }
    setNotice(null);
    await placeOrder({ paymentMethod: quote.paymentMethod, expectedGrandTotal: quote.grandTotal });
  }

  /** «Confirmar el nuevo total»: the explicit click after a PRICE_CHANGED. */
  async function confirmNewTotal() {
    if (submitting.current || !priceChange || ordersPaused) return;
    if (refreshing) {
      setNotice("Estamos actualizando el total. Esperá un momento y volvé a confirmar.");
      return;
    }
    setTriedSubmit(true);
    if (Object.keys(errors).length > 0) {
      setFocusRequest((n) => n + 1);
      return;
    }
    const confirmed = priceChange.quote;
    setPriceChange(null);
    await placeOrder({
      paymentMethod: confirmed.paymentMethod,
      expectedGrandTotal: confirmed.grandTotal,
    });
  }

  async function placeOrder(pricing: { paymentMethod: PaymentMethod; expectedGrandTotal: number }) {
    // RF-13: a cart that cannot be bought is fixed first; nothing is sent.
    if (problems.size > 0) {
      // The verdict may be old (stock came back): ask again.
      void queryClient.invalidateQueries({ queryKey: CART_CHECK_QUERY_KEY });
      void queryClient.invalidateQueries({ queryKey: CHECKOUT_QUOTE_QUERY_KEY });
      const box = cartBoxRef.current;
      box?.scrollIntoView?.({ block: "center" });
      box?.focus({ preventScroll: true });
      return;
    }

    submitting.current = true;
    // A signed-in buyer whose short session ran out would otherwise be
    // seen as a guest (an expired cookie is not even sent): renew it first.
    if (user) await ensureFreshSession(queryClient);
    // A new method or total is a new body, so a new idempotency key.
    const body = buildCheckoutInput(effective, cart.lines, pricing);
    createOrder.mutate(
      { body, idempotencyKey: idempotencyKeyFor(body) },
      {
        onSuccess: (order) => {
          completed.current = true;
          forgetIdempotencyKey();
          // The order exists: the draft has done its job (RF-15).
          clearCheckoutDraft();
          unavailableLines.clear();
          if (order.accessToken) saveOrderAccessToken(order.orderNumber, order.accessToken);
          navigate(`/order/${order.orderNumber}`, { replace: true });
          cartActions.clear();
        },
        onError: (error) => {
          submitting.current = false;
          // Same key with other data: start over with a new one. Any other
          // failure keeps the key, so retrying the same order is safe.
          if (error instanceof ApiClientError && error.code === "IDEMPOTENCY_KEY_REUSED") {
            forgetIdempotencyKey();
          }
          // RF-18: the shop paused online orders while the buyer was here.
          // Nothing was created; cart, form and Idempotency-Key stay (a retry
          // of an order made before the pause returns that order).
          if (error instanceof ApiClientError && error.code === "ONLINE_ORDERS_PAUSED") {
            setPausedNow(true);
            void queryClient.invalidateQueries({ queryKey: CHECKOUT_OPTIONS_QUERY_KEY });
            return;
          }
          // RF-16: the total changed since the buyer saw it. Nothing was
          // created; the form stays and the new total needs a click.
          if (error instanceof ApiClientError && error.code === "PRICE_CHANGED") {
            const details = (error.details ?? {}) as {
              quote?: CheckoutQuoteDto;
              reasons?: unknown;
              priceChange?: PriceChangeDto;
            };
            if (details.quote) {
              const structured =
                details.priceChange && Array.isArray(details.priceChange.reasons)
                  ? details.priceChange
                  : null;
              setPriceChange({
                forKey: `${paymentMethod}|${signature}`,
                previousTotal: structured?.previousTotal ?? pricing.expectedGrandTotal,
                structured,
                quote: details.quote,
                reasons: Array.isArray(details.reasons)
                  ? details.reasons.filter((r): r is string => typeof r === "string")
                  : [],
              });
              void queryClient.invalidateQueries({ queryKey: CHECKOUT_QUOTE_QUERY_KEY });
              return;
            }
          }
          // The line the API refused (RF-13, RF-15) is marked here and in the
          // cart, and the cart is checked again; the form stays as it is.
          const line =
            error instanceof ApiClientError
              ? problemFromOrderError(error.code, error.details)
              : null;
          if (line) {
            unavailableLines.mark(line.variantId, line.problem);
            // Both answers are older than the refusal: the cart (that asks
            // on entering) must not reuse them for ANSWER_FRESH_MS.
            void queryClient.invalidateQueries({ queryKey: CART_CHECK_QUERY_KEY });
            void queryClient.invalidateQueries({ queryKey: CHECKOUT_QUOTE_QUERY_KEY });
            return;
          }
          setSubmitError(presentCheckoutError(error));
        },
      },
    );
  }

  const missing = triedSubmit ? CHECKOUT_FIELD_ORDER.filter((field) => errors[field]) : [];
  // RF-13 D: empty required fields and filled-but-wrong ones (a tax id that
  // does not check out, a short phone) are told apart.
  const empty = missing.filter((field) => String(effective[field]).trim() === "");
  const pending = createOrder.isPending;
  const consumer = values.ivaConditionCode === CONSUMIDOR_FINAL;

  return (
    <Container className="py-10 sm:py-12">
      <SeoHead title="Checkout" />
      <h1 className="font-display text-2xl font-semibold text-text sm:text-3xl">
        Finalizar pedido
      </h1>
      {/* RF-13 B: buying never requires an account; signing in is offered,
          and it brings the buyer back here with what they typed (RF-15). */}
      {!user && (
        <p className="mt-2 text-sm text-text-muted">
          <strong className="font-semibold text-text">
            No necesitás crear una cuenta para comprar.
          </strong>{" "}
          Si ya tenés una, podés{" "}
          <Link
            to="/login"
            state={{ from: "/checkout" }}
            className="font-medium text-primary hover:underline"
          >
            ingresar
          </Link>{" "}
          para ver el pedido en tu historial (opcional).
        </p>
      )}

      <div className="mt-8 grid gap-8 lg:grid-cols-[minmax(0,1fr)_24rem] lg:gap-10">
        <form
          ref={formRef}
          noValidate
          onSubmit={(event) => void handleSubmit(event)}
          aria-describedby="checkout-required-legend checkout-errors"
          className="min-w-0 space-y-8"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <p id="checkout-required-legend" className="text-sm text-text-muted">
              Los campos marcados con (
              <span aria-hidden="true" className="font-semibold text-danger">
                *
              </span>
              <span className="sr-only">asterisco</span>) son obligatorios.
            </p>
            {draftHasData(values) && (
              <button
                type="button"
                onClick={discard}
                className="text-sm font-medium text-text-muted underline hover:text-danger"
              >
                Borrar los datos del formulario
              </button>
            )}
          </div>

          <div role="status" aria-live="polite">
            {cartChanged && !discarded && (
              <p className="flex items-start gap-2 rounded-lg border border-primary/40 bg-primary/10 px-4 py-3 text-sm text-text">
                <OrderIcon name="check" className="mt-0.5 h-4 w-4 text-primary" />
                Actualizamos tu carrito. Conservamos los datos que ya completaste.
              </p>
            )}
            {discarded && (
              <p className="rounded-lg border border-border bg-surface-muted px-4 py-3 text-sm text-text-muted">
                Borramos los datos que habías completado.
              </p>
            )}
          </div>

          <div id="checkout-errors" aria-live="assertive">
            {missing.length > 0 && (
              <div
                role="alert"
                className="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger"
              >
                <p className="flex items-center gap-2 font-semibold">
                  <OrderIcon name="x" className="h-4 w-4" />
                  {empty.length > 0
                    ? "Completá los campos obligatorios para continuar."
                    : "Revisá los datos marcados en rojo para continuar."}
                </p>
                <p className="mt-1 text-text">
                  {missing.length === 1
                    ? "Falta corregir 1 campo, marcado en rojo."
                    : `Faltan corregir ${missing.length} campos, marcados en rojo.`}{" "}
                  Lo que ya escribiste se conserva.
                </p>
              </div>
            )}
            {problems.size > 0 && (
              <div
                ref={cartBoxRef}
                tabIndex={-1}
                role="alert"
                data-error-kind="cart"
                className="mt-3 rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger first:mt-0"
              >
                <p className="flex items-center gap-2 font-semibold">
                  <OrderIcon name="x" className="h-4 w-4" />
                  Revisá tu carrito
                </p>
                <p className="mt-1 text-text">{cartProblemsMessage(problems)}</p>
                <Link to="/cart" className="mt-2 inline-block font-semibold underline">
                  Revisar el carrito
                </Link>
                <button
                  type="button"
                  onClick={() => void availability.refresh()}
                  disabled={availability.refreshing || availability.waitSeconds > 0}
                  className="ml-4 mt-2 inline-block font-semibold underline disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {availability.refreshing ? "Actualizando…" : "Actualizar disponibilidad"}
                </button>
              </div>
            )}
            {submitError && (
              <div
                role="alert"
                data-error-kind={submitError.fix}
                className="mt-3 rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger first:mt-0"
              >
                <p className="font-semibold">{SUBMIT_ERROR_TITLE[submitError.fix]}</p>
                <p className="mt-1 text-text">{submitError.message}</p>
                {submitError.fix === "cart" && (
                  <Link to="/cart" className="mt-2 inline-block font-semibold underline">
                    Revisar el carrito
                  </Link>
                )}
              </div>
            )}
          </div>

          <Section icon="user" legend="Datos de contacto">
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField
                label="Nombre"
                autoComplete="given-name"
                required
                requiredMark
                placeholder="Ej.: María José"
                {...bind("firstName")}
              />
              <FormField
                label="Apellido"
                autoComplete="family-name"
                required
                requiredMark
                placeholder="Ej.: Gómez"
                {...bind("lastName")}
              />
              <FormField
                label="Email"
                type="email"
                autoComplete="email"
                inputMode="email"
                required
                requiredMark
                placeholder="Ej.: nombre@correo.com"
                {...bind("email")}
              />
              {/* RF-12: type tel (never number: it would drop leading zeros
                  and show a spinner) with the numeric keypad; only digits are
                  kept, whatever is typed, pasted or autofilled. No maxLength:
                  it would cut a pasted "+54 9 …" before it is cleaned. */}
              <FormField
                label="Teléfono"
                type="tel"
                autoComplete="tel"
                inputMode="numeric"
                required
                requiredMark
                placeholder="Ej.: 3885123456"
                hint={
                  phoneCleaned
                    ? "Ingresá tu número con código de área, sin espacios ni guiones. Quitamos los signos que no son números."
                    : "Ingresá tu número con código de área, sin espacios ni guiones."
                }
                {...bind("phone")}
                onChange={(event) => {
                  const digits = normalizePhone(event.target.value);
                  // Stays until the field is emptied: no flicker per key.
                  if (digits !== event.target.value) setPhoneCleaned(true);
                  else if (digits === "") setPhoneCleaned(false);
                  update("phone", digits);
                }}
              />
            </div>
          </Section>

          <Section icon="store" legend="Entrega">
            {deliveryEnabled && (
              <div
                role="radiogroup"
                aria-label="Método de entrega"
                className="mb-5 grid gap-3 sm:grid-cols-2"
              >
                <ChoiceCard
                  name="deliveryMethod"
                  checked={values.deliveryMethod === "PICKUP"}
                  onChange={() => update("deliveryMethod", "PICKUP")}
                  title="Retiro en el local"
                  subtitle={pickupPriceLabel(options.data)}
                />
                <ChoiceCard
                  name="deliveryMethod"
                  checked={values.deliveryMethod === "DELIVERY"}
                  onChange={() => update("deliveryMethod", "DELIVERY")}
                  title="Envío a domicilio"
                  subtitle="Según las condiciones de envío vigentes"
                />
              </div>
            )}

            {values.deliveryMethod === "PICKUP" ? (
              <PickupChoice
                options={options.data}
                loading={options.isLoading}
                failed={options.isError}
                value={effective.branchId}
                error={shown("branchId")}
                onChange={(id) => update("branchId", id)}
              />
            ) : (
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField
                  className="sm:col-span-2"
                  label="Nombre de quien recibe"
                  autoComplete="name"
                  required
                  requiredMark
                  {...bind("recipientName")}
                />
                <FormField
                  label="Calle"
                  autoComplete="address-line1"
                  required
                  requiredMark
                  {...bind("streetName")}
                />
                <FormField label="Número" required requiredMark {...bind("streetNumber")} />
                <FormField label="Piso" optionalMark {...bind("floor")} />
                <FormField label="Departamento" optionalMark {...bind("apartment")} />
                <FormField
                  label="Localidad"
                  autoComplete="address-level2"
                  required
                  requiredMark
                  {...bind("city")}
                />
                <SelectField
                  label="Provincia"
                  name="provinceCode"
                  value={values.provinceCode}
                  error={shown("provinceCode")}
                  onBlur={() => leave("provinceCode")}
                  onChange={(value) =>
                    update("provinceCode", value as CheckoutFormValues["provinceCode"])
                  }
                >
                  <option value="">Elegí una provincia</option>
                  {ARGENTINE_PROVINCES.map((province) => (
                    <option key={province.code} value={province.code}>
                      {province.name}
                    </option>
                  ))}
                </SelectField>
                <FormField
                  label="Código postal"
                  autoComplete="postal-code"
                  required
                  requiredMark
                  placeholder="Ej.: 4600"
                  {...bind("postalCode")}
                />
                <FormField
                  className="sm:col-span-2"
                  label="Referencias"
                  optionalMark
                  {...bind("references")}
                />
              </div>
            )}
          </Section>

          {offeredMethods.length > 1 && (
            <PaymentMethodSelector
              methods={offeredMethods}
              value={paymentMethod}
              onChange={setChosenMethod}
              totalsByMethod={quote?.totalsByMethod ?? null}
              quote={quote}
            />
          )}

          <Section icon="receipt" legend="Facturación" optional>
            <p className="text-sm text-text-muted">
              Si necesitás factura a tu nombre o de tu empresa, completá estos datos: se guardan con
              tu pedido para emitir el comprobante fiscal que corresponda. El número de pedido no es
              una factura.
            </p>
            <label className="mt-4 flex items-start gap-3 text-sm text-text">
              <input
                type="checkbox"
                checked={values.invoiceRequested}
                onChange={(e) => update("invoiceRequested", e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-[var(--color-primary)]"
              />
              Necesito factura con mis datos
            </label>
            {values.invoiceRequested && (
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <SelectField
                  className="sm:col-span-2 sm:max-w-sm"
                  label="Condición frente al IVA"
                  name="ivaConditionCode"
                  value={String(values.ivaConditionCode)}
                  onChange={(value) => update("ivaConditionCode", Number(value))}
                  autoComplete="off"
                >
                  {CHECKOUT_IVA_CONDITIONS.map((condition) => (
                    <option key={condition.code} value={condition.code}>
                      {condition.label}
                    </option>
                  ))}
                </SelectField>
                <FormField
                  label={consumer ? "Nombre completo" : "Razón social"}
                  required
                  requiredMark
                  {...bind("billingName")}
                />
                <FormField
                  label={consumer ? "DNI o CUIL" : "CUIT"}
                  inputMode="numeric"
                  required
                  requiredMark
                  placeholder={consumer ? "Ej.: 30123456" : "Ej.: 20-30123456-7"}
                  hint={
                    taxIdDropped && values.billingTaxId === ""
                      ? "Por seguridad no guardamos este dato al recargar la página: ingresalo de nuevo."
                      : consumer
                        ? "DNI de 7 u 8 dígitos o CUIL de 11."
                        : "11 dígitos."
                  }
                  {...bind("billingTaxId")}
                />
                <FormField
                  className="sm:col-span-2"
                  label="Domicilio de facturación"
                  optionalMark
                  {...bind("billingAddressLine")}
                />
              </div>
            )}
          </Section>

          <div className="space-y-3">
            <div
              aria-busy={refreshing}
              className={`flex items-baseline justify-between rounded-lg border border-border bg-surface-muted px-4 py-3 lg:hidden ${
                refreshing && shownQuote ? "opacity-60" : ""
              }`}
            >
              <span className="text-sm text-text-muted">
                {shownQuote ? "Total" : "Total estimado"}
              </span>
              <span className="font-display text-xl font-bold text-text">
                {formatPrice(shownQuote ? shownQuote.grandTotal : cart.estimatedSubtotal)}
              </span>
            </div>
            {priceChange && (
              <div
                role="alert"
                data-error-kind="price-changed"
                className="rounded-lg border border-warning/50 bg-warning/10 px-4 py-3 text-sm text-text"
              >
                <p className="font-semibold text-warning">
                  {priceChange.structured && priceChange.structured.previousTotal === null
                    ? `El total ahora es ${formatPrice(priceChange.structured.currentTotal)}.`
                    : `El total cambió: antes ${formatPrice(priceChange.previousTotal)}, ahora ${formatPrice(priceChange.structured ? priceChange.structured.currentTotal : priceChange.quote.grandTotal)}.`}
                </p>
                {priceChangeReasons(priceChange).length > 0 && (
                  <ul className="mt-1 list-disc pl-5">
                    {priceChangeReasons(priceChange).map((reason, index) => (
                      <li key={`${index}-${reason}`}>{reason}</li>
                    ))}
                  </ul>
                )}
                <p className="mt-2">No enviamos tu pedido: revisalo y confirmá para continuar.</p>
              </div>
            )}
            {/* Reserved line: the total refreshing or failing never moves the
                layout. role=status announces it politely. */}
            <div className="min-h-6 text-sm text-text-muted" role="status" aria-live="polite">
              {!priceChange && refreshing && (
                <span className="flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className="h-4 w-4 rounded-full border-2 border-primary/30 border-t-primary motion-safe:animate-spin"
                  />
                  Actualizando el total…
                </span>
              )}
              {!priceChange && quoteFailed && availability.waitSeconds > 0 && (
                <span>
                  Hay muchas consultas en este momento. Volvemos a calcular el total en{" "}
                  {waitText(availability.waitSeconds)}; lo que escribiste se conserva.
                </span>
              )}
              {!priceChange && quoteFailed && availability.waitSeconds === 0 && (
                <span>
                  No pudimos calcular el total. Revisá tu conexión e intentá de nuevo.{" "}
                  <button
                    type="button"
                    onClick={() => void quoteQuery.refetch()}
                    className="font-semibold text-primary underline"
                  >
                    Reintentar
                  </button>
                </span>
              )}
            </div>
            {!quote && !priceChange && notice && (refreshing || quoteFailed || quotePaused) && (
              <p role="alert" className="text-sm font-semibold text-danger">
                {notice}
              </p>
            )}
            {ordersPaused && (
              <OnlineOrdersPausedNotice
                id="checkout-orders-paused"
                retrying={options.isFetching}
                onRetry={() => {
                  setRetried(true);
                  void refetchOptions({ cancelRefetch: false });
                }}
                retryMessage={
                  retried && !options.isFetching
                    ? "Seguimos con las compras pausadas. Probá de nuevo en unos minutos."
                    : undefined
                }
              />
            )}
            {priceChange ? (
              <button
                type="button"
                onClick={() => void confirmNewTotal()}
                disabled={pending || refreshing}
                aria-disabled={ordersPaused || undefined}
                aria-describedby={ordersPaused ? "checkout-orders-paused" : undefined}
                aria-busy={pending || refreshing}
                className="flex min-h-12 w-full items-center justify-center gap-2 rounded-lg bg-cta px-6 py-3 text-base font-bold text-on-cta transition hover:bg-cta-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-wait disabled:opacity-70 aria-disabled:cursor-not-allowed aria-disabled:opacity-70 sm:w-auto"
              >
                Revisar y confirmar el nuevo total
              </button>
            ) : (
              <button
                type="submit"
                disabled={pending || !quote}
                aria-disabled={pending || !quote || ordersPaused}
                aria-describedby={ordersPaused ? "checkout-orders-paused" : undefined}
                aria-busy={pending}
                className="flex min-h-12 w-full items-center justify-center gap-2 rounded-lg bg-primary px-6 py-3 text-base font-bold text-surface transition hover:bg-primary-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-wait disabled:opacity-70 aria-disabled:cursor-not-allowed aria-disabled:opacity-70 sm:w-auto"
              >
                {pending && (
                  <span
                    aria-hidden="true"
                    className="h-4 w-4 rounded-full border-2 border-surface/40 border-t-surface motion-safe:animate-spin"
                  />
                )}
                {pending ? "Creando tu pedido…" : "Confirmar pedido"}
              </button>
            )}
            <p className="text-sm text-text-muted">
              {paymentMethod === "BANK_TRANSFER"
                ? "Al confirmar reservamos tus productos por un tiempo limitado. Después tenés que transferir y esperar la acreditación; te contactamos con los datos."
                : "Al confirmar reservamos tus productos por un tiempo limitado. En el paso siguiente pagás con Mercado Pago."}
            </p>
          </div>
        </form>

        <OrderSummary
          options={options.data}
          deliveryMethod={values.deliveryMethod}
          problems={problems}
          quote={priceChange ? priceChange.quote : shownQuote}
          refreshing={refreshing && !priceChange}
          onChangeQuantity={(key, quantity) => cartActions.updateQuantity(key, quantity)}
          onRemove={(key) => cartActions.remove(key)}
        />
      </div>
    </Container>
  );
}

/** The causes listed under «El total cambió…». With the API's structured
 * `priceChange` the filter is by code (TOTAL_CHANGED is already the header,
 * with both totals); an answer without it lists the legacy texts whole. */
function priceChangeReasons(change: {
  structured: PriceChangeDto | null;
  reasons: string[];
}): string[] {
  if (!change.structured) return change.reasons;
  return change.structured.reasons
    .filter((reason) => reason.code !== "TOTAL_CHANGED")
    .map((reason) => reason.message);
}

function quoteLineOf(
  quote: CheckoutQuoteDto | null,
  index: number,
  variantId: string,
): QuoteLineDto | null {
  const line = quote?.lines[index];
  return line && line.variantId === variantId ? line : null;
}

function pickupPriceLabel(options: CheckoutOptionsDto | undefined): string {
  if (!options) return "";
  return options.pickup.customerPrice === 0
    ? "Sin costo"
    : formatPrice(options.pickup.customerPrice);
}

const SUBMIT_ERROR_TITLE: Record<CheckoutErrorPresentation["fix"], string> = {
  cart: "Revisá tu carrito",
  form: "Revisá los datos del pedido",
  retry: "No pudimos completar el pedido",
  session: "Tu sesión",
};

function OrderSummary({
  options,
  deliveryMethod,
  problems,
  quote,
  refreshing,
  onChangeQuantity,
  onRemove,
}: {
  quote: CheckoutQuoteDto | null;
  /** The total is being asked again: the previous one stays, dimmed. */
  refreshing: boolean;
  onChangeQuantity: (key: string, quantity: number) => void;
  onRemove: (key: string) => void;
  options: CheckoutOptionsDto | undefined;
  deliveryMethod: CheckoutFormValues["deliveryMethod"];
  problems: ReadonlyMap<string, CartItemProblem>;
}) {
  const cart = useCart();
  const pickup = deliveryMethod === "PICKUP";
  return (
    <aside
      aria-labelledby="checkout-summary-heading"
      aria-busy={refreshing}
      className="h-fit min-w-0 rounded-xl border border-border bg-surface-muted p-5 lg:sticky lg:top-6"
    >
      <h2
        id="checkout-summary-heading"
        className="flex items-center gap-2 font-display text-lg font-semibold text-text"
      >
        <span className="flex h-8 w-8 items-center justify-center rounded-md bg-primary/10 text-primary">
          <OrderIcon name="box" className="h-4 w-4" />
        </span>
        Tu pedido
      </h2>
      <ul className="mt-4 divide-y divide-border">
        {cart.lines.map((line, index) => {
          const problem = problems.get(line.key);
          // A line that cannot be bought at all (variant gone, other product…)
          // shows its real reason, never a stock text or a quoted $ 0.
          const blocked = isBlockingProblem(problem);
          const quoted = blocked ? null : quoteLineOf(quote, index, line.variantId);
          const shortage = blocked ? null : availableUnits(line, quoted);
          return (
            <li key={line.key} className="flex gap-3 py-3 text-sm">
              <CartLinePhoto line={line} />
              <div className="min-w-0 flex-1">
                <p className="font-medium text-text">{line.productName}</p>
                <CartLineDetails line={line} />
                {blocked ? (
                  <p className="mt-1 text-text-muted">Cantidad: {line.quantity}</p>
                ) : quoted ? (
                  <BenefitLines line={quoted} />
                ) : (
                  <p className="mt-1 text-text-muted">
                    {line.quantity} × {formatPrice(line.unitPrice)}
                  </p>
                )}
                {quoted && <p className="text-text-muted">Cantidad: {line.quantity}</p>}
                {shortage !== null ? (
                  <StockShortage
                    line={line}
                    available={shortage}
                    onChangeQuantity={(quantity) => onChangeQuantity(line.key, quantity)}
                    onRemove={() => onRemove(line.key)}
                  />
                ) : (
                  problem && (
                    <p className="mt-1 font-semibold text-danger">
                      {CART_PROBLEM_COPY[problem]}{" "}
                      <Link to="/cart" className="underline">
                        Corregilo en el carrito
                      </Link>
                    </p>
                  )
                )}
              </div>
              {!blocked && (
                <div className="shrink-0 text-right">
                  {quoted && quoted.discountAmount > 0 && (
                    <p className="text-text-muted">
                      <span className="sr-only">Precio regular: </span>
                      <s>{formatPrice(quoted.regularLineTotal)}</s>
                    </p>
                  )}
                  <p className="font-semibold text-text">
                    {formatPrice(
                      quoted?.lineTotal ?? Math.round(line.unitPrice * 100 * line.quantity) / 100,
                    )}
                  </p>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <dl
        className={`mt-4 space-y-2 border-t border-border pt-4 text-sm ${
          refreshing && quote ? "opacity-60" : ""
        }`}
      >
        <div className="flex justify-between">
          <dt className="text-text-muted">{quote ? "Subtotal" : "Subtotal estimado"}</dt>
          <dd className="text-text">
            {formatPrice(quote ? quote.regularSubtotal : cart.estimatedSubtotal)}
          </dd>
        </div>
        {quote && quote.discountTotal > 0 && (
          <div className="flex justify-between">
            <dt className="text-text-muted">Descuento</dt>
            <dd className="text-text">−{formatPrice(quote.discountTotal)}</dd>
          </div>
        )}
        <div className="flex justify-between">
          <dt className="text-text-muted">{pickup ? "Retiro en el local" : "Envío"}</dt>
          <dd className={pickup ? "font-semibold text-success-strong" : "text-text-muted"}>
            {pickup ? pickupPriceLabel(options) : "Según condiciones vigentes"}
          </dd>
        </div>
        <div className="flex items-baseline justify-between border-t border-border pt-3">
          <dt className="text-base font-semibold text-text">
            {quote ? "Total" : "Total estimado"}
          </dt>
          <dd className="font-display text-2xl font-bold text-primary">
            {formatPrice(quote ? quote.grandTotal : cart.estimatedSubtotal)}
          </dd>
        </div>
      </dl>
      {quote && <HowToPay quote={quote} options={options} />}
      <p className="mt-3 text-xs text-text-muted">
        Los precios y la disponibilidad se verifican al confirmar el pedido.
      </p>
      <Link
        to="/cart"
        className="mt-4 inline-block text-sm font-medium text-primary hover:underline"
      >
        Editar carrito
      </Link>
    </aside>
  );
}

function Section({
  icon,
  legend,
  optional = false,
  children,
}: {
  icon: "user" | "store" | "receipt";
  legend: string;
  optional?: boolean;
  children: ReactNode;
}) {
  return (
    <fieldset className="min-w-0 rounded-xl border border-border bg-surface-muted p-4 sm:p-6">
      <legend className="sr-only">{legend}</legend>
      <p
        aria-hidden="true"
        className="mb-5 flex items-center gap-2 font-display text-lg font-semibold text-text"
      >
        <span className="flex h-8 w-8 items-center justify-center rounded-md bg-primary/10 text-primary">
          <OrderIcon name={icon} className="h-4 w-4" />
        </span>
        {legend}
        {optional && <span className="text-sm font-normal text-text-muted">(opcional)</span>}
      </p>
      {children}
    </fieldset>
  );
}

function ChoiceCard({
  name,
  checked,
  onChange,
  title,
  subtitle,
}: {
  name: string;
  checked: boolean;
  onChange: () => void;
  title: string;
  subtitle: string;
}) {
  return (
    <label
      className={`flex cursor-pointer items-start gap-3 rounded-md border px-4 py-3 text-sm transition focus-within:ring-2 focus-within:ring-primary ${
        checked ? "border-primary bg-primary/5" : "border-border hover:border-primary/60"
      }`}
    >
      <input
        type="radio"
        name={name}
        checked={checked}
        onChange={onChange}
        className="mt-0.5 accent-[var(--color-primary)]"
      />
      <span>
        <span className="block font-medium text-text">{title}</span>
        <span className="block text-text-muted">{subtitle}</span>
      </span>
    </label>
  );
}

/** RF-03: one enabled branch → a card, already chosen (no selector). Several
 * (not the case today) → the buyer picks one. Name and address come from the
 * branches configuration via the API — never written in this component. */
function PickupChoice({
  options,
  loading,
  failed,
  value,
  error,
  onChange,
}: {
  options: CheckoutOptionsDto | undefined;
  loading: boolean;
  failed: boolean;
  value: string;
  error?: string;
  onChange: (id: string) => void;
}) {
  const errorId = useId();
  const branches = options?.pickup.branches ?? [];
  if (loading) return <p className="text-sm text-text-muted">Cargando el lugar de retiro…</p>;
  if (failed || branches.length === 0) {
    return (
      <p role="alert" className="text-sm text-danger">
        No pudimos cargar el lugar de retiro. Recargá la página o consultanos por WhatsApp.
      </p>
    );
  }
  if (branches.length === 1) {
    const branch = branches[0]!;
    return (
      <div
        className="flex items-start gap-3 rounded-lg border border-primary/40 bg-primary/10 p-4 text-sm"
        aria-label="Lugar de retiro"
        role="group"
      >
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-surface-muted text-primary">
          <OrderIcon name="store" className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-text">{branch.name}</p>
          <p className="text-text-muted">{branch.address}</p>
          <p className="mt-1 text-text">Retiro en el local</p>
        </div>
        <p className="shrink-0 font-semibold text-success-strong">{pickupPriceLabel(options)}</p>
      </div>
    );
  }
  return (
    <div>
      <p
        className="mb-2 text-sm font-medium text-text after:ml-0.5 after:font-semibold after:text-danger after:content-['*']"
        id={`${errorId}-label`}
      >
        Retirás en
      </p>
      <div
        role="radiogroup"
        aria-labelledby={`${errorId}-label`}
        aria-describedby={error ? errorId : undefined}
        aria-required="true"
        className="space-y-2"
      >
        {branches.map((branch) => (
          <label
            key={branch.id}
            className={`flex cursor-pointer items-start gap-3 rounded-md border px-4 py-3 text-sm ${value === branch.id ? "border-primary bg-primary/5" : "border-border"}`}
          >
            <input
              type="radio"
              name="branchId"
              value={branch.id}
              checked={value === branch.id}
              onChange={() => onChange(branch.id)}
              aria-invalid={Boolean(error) && !value}
              className="mt-0.5 accent-[var(--color-primary)]"
            />
            <span>
              <span className="block font-medium text-text">{branch.name}</span>
              <span className="block text-text-muted">{branch.address}</span>
            </span>
          </label>
        ))}
      </div>
      {error && (
        <p id={errorId} role="alert" className="mt-1.5 text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

function SelectField({
  label,
  name,
  value,
  error,
  onChange,
  onBlur,
  children,
  className,
  autoComplete = "address-level1",
}: {
  label: string;
  name: string;
  value: string;
  error?: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  children: ReactNode;
  className?: string;
  autoComplete?: string;
}) {
  const id = useId();
  return (
    <div className={className}>
      <label
        htmlFor={id}
        className="mb-1.5 block text-sm font-medium text-text after:ml-0.5 after:font-semibold after:text-danger after:content-['*']"
      >
        {label}
      </label>
      <select
        id={id}
        name={name}
        value={value}
        required
        autoComplete={autoComplete}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
        className={`w-full rounded-md border bg-surface-muted px-4 py-2.5 text-text focus-visible:border-primary ${error ? "border-2 border-danger" : "border-border"}`}
      >
        {children}
      </select>
      {error && (
        <p id={`${id}-error`} role="alert" className="mt-1.5 text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
