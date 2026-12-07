import { useEffect, useRef, useState } from "react";
import { StatusMessage } from "../ui/StatusMessage";

/** «en N minutos», rounded up, never less than 1; no figure when the API gave none. */
export function rateLimitedWait(retryAfterSeconds?: number): string {
  if (!retryAfterSeconds || retryAfterSeconds <= 0) return "en unos minutos";
  const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
  return minutes === 1 ? "en 1 minuto" : `en ${minutes} minutos`;
}

export function rateLimitedText(retryAfterSeconds?: number): string {
  return `Hiciste muchas consultas seguidas. Probá de nuevo ${rateLimitedWait(retryAfterSeconds)}.`;
}

/** The order page's answer to a 429: neutral, says nothing about the order. */
export function RateLimitedMessage({ retryAfterSeconds }: { retryAfterSeconds?: number }) {
  return (
    <StatusMessage
      variant="empty"
      heading="Demasiadas consultas"
      message={rateLimitedText(retryAfterSeconds)}
    />
  );
}

/** When an order is already on screen, a 429 on a refresh is only a note. */
export function RateLimitedNote({ retryAfterSeconds }: { retryAfterSeconds?: number }) {
  return (
    <p role="status" className="mb-4 rounded-md bg-surface-muted px-4 py-3 text-sm text-text-muted">
      {rateLimitedText(retryAfterSeconds)}
    </p>
  );
}

/** BUG-MP-001: the order on screen is followed automatically; when that
 * cannot happen right now, say so plainly (the last known state stays). */
export function AutoRefreshNote({ offline, retrying }: { offline: boolean; retrying: boolean }) {
  // The live region is always mounted (screen readers do not reliably
  // announce a region that appears with its text already in it).
  const text = offline
    ? "Sin conexión. Te mostramos el último estado conocido y lo actualizamos apenas vuelva la conexión."
    : retrying
      ? "No pudimos actualizar el estado del pedido. Volvemos a intentarlo automáticamente."
      : "";
  return (
    <p
      role="status"
      className={
        text ? "mb-4 rounded-md bg-surface-muted px-4 py-3 text-sm text-text-muted" : "sr-only"
      }
    >
      {text}
    </p>
  );
}

/** Announces the order's new state to screen readers when it changes while
 * the page is open (never on the first render: the heading says it). */
export function OrderChangeAnnouncer({ title }: { title: string }) {
  const previous = useRef(title);
  const [announced, setAnnounced] = useState("");
  useEffect(() => {
    if (title === previous.current) return;
    previous.current = title;
    setAnnounced(`Tu pedido se actualizó: ${title}`);
  }, [title]);
  return (
    <p className="sr-only" aria-live="polite">
      {announced}
    </p>
  );
}
