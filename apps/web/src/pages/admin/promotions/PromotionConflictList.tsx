import type { PromotionConflictDto } from "@soluciones-opticas/shared";

const SHOWN = 8;

// «Variante en dos grupos o en otra promoción»: the list the admin must
// resolve before saving or activating (docs/PROMOCIONES.md §4).
export function PromotionConflictList({
  conflicts,
}: {
  conflicts: readonly PromotionConflictDto[];
}) {
  if (conflicts.length === 0) return null;
  return (
    <div className="text-sm text-text">
      <ul className="list-disc space-y-0.5 pl-5">
        {conflicts.slice(0, SHOWN).map((conflict) => (
          <li
            key={`${conflict.variantId}-${conflict.otherPromotionId ?? conflict.otherPromotionName}`}
          >
            <span className="font-medium">{conflict.productName}</span> · SKU {conflict.sku}: ya
            está en {conflict.otherPromotionName}
          </li>
        ))}
      </ul>
      {conflicts.length > SHOWN && (
        <p className="mt-1 text-text-muted">y {conflicts.length - SHOWN} más.</p>
      )}
    </div>
  );
}
