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
