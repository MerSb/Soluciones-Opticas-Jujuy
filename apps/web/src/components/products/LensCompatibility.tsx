import type { PublicLensTypeDto } from "@soluciones-opticas/shared";

/**
 * Which lens types this frame takes (monofocal, bifocal, progresivo…), as
 * the admin set them. Information only: no prices, no quote — lenses are
 * arranged with the shop. With nothing set it says so; it never means the
 * frame takes no lenses.
 *
 * RF-16: with `onSelect` the chips can be marked, only to tell the shop
 * which lens the visitor is asking about (WhatsApp inquiry). Marking one
 * adds nothing to the cart and prices nothing.
 */
export function LensCompatibility({
  lensTypes,
  selectedId = null,
  onSelect,
}: {
  lensTypes: PublicLensTypeDto[];
  selectedId?: string | null;
  onSelect?: (id: string | null) => void;
}) {
  return (
    <section aria-labelledby="lens-compatibility-title">
      <h2 id="lens-compatibility-title" className="text-sm font-medium text-text">
        Cristales compatibles
      </h2>
      {lensTypes.length === 0 ? (
        <p className="mt-1 text-sm text-text-muted">Compatibilidad por consultar.</p>
      ) : (
        <ul className="mt-2 flex flex-wrap gap-2">
          {lensTypes.map((type) => {
            const chip = "rounded-full border px-3 py-1 text-sm";
            return (
              <li key={type.id} title={type.description ?? undefined}>
                {onSelect ? (
                  <button
                    type="button"
                    aria-pressed={selectedId === type.id}
                    onClick={() => onSelect(selectedId === type.id ? null : type.id)}
                    className={`${chip} min-h-9 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                      selectedId === type.id
                        ? "border-primary bg-primary/10 font-semibold text-primary"
                        : "border-border text-text hover:border-primary"
                    }`}
                  >
                    {type.name}
                  </button>
                ) : (
                  <span className={`${chip} block border-border text-text`}>{type.name}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <p className="mt-2 text-xs text-text-muted">
        La graduación y el precio de los cristales se coordinan con la óptica.
      </p>
    </section>
  );
}
