import { useState } from "react";
import type { PromotionKind, PromotionPreviewRowDto } from "@soluciones-opticas/shared";
import { ProductImage } from "../../../components/products/ProductImage";
import { CLOUDINARY_WIDTHS } from "../../../lib/cloudinary";
import { formatMoney } from "./promotion-format";

const PAGE = 12;

// Photo, regular price and new price of the variants a promotion reaches.
// The new price is what the API returned; nothing is computed here.
export function PromotionPreviewTable({
  rows,
  kind,
  initialCount = PAGE,
  allowMore = true,
}: {
  rows: readonly PromotionPreviewRowDto[];
  kind: PromotionKind;
  initialCount?: number;
  allowMore?: boolean;
}) {
  const [shown, setShown] = useState(initialCount);
  const visible = rows.slice(0, shown);
  return (
    <div className="space-y-2">
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full min-w-[560px] text-left text-sm">
          <thead className="bg-surface-muted text-text-muted">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">
                Anteojo
              </th>
              <th scope="col" className="px-3 py-2 font-medium">
                Precio regular
              </th>
              <th scope="col" className="px-3 py-2 font-medium">
                Precio nuevo
              </th>
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => (
              <tr key={row.variantId} className="border-t border-border align-middle">
                <td className="px-3 py-2">
                  <div className="flex items-center gap-3">
                    {row.photoPublicId ? (
                      <ProductImage
                        publicId={row.photoPublicId}
                        alt={`Foto de ${row.productName}, SKU ${row.sku}`}
                        widths={CLOUDINARY_WIDTHS.adminThumbnail}
                        aspectRatio="1 / 1"
                        fit="contain"
                        className="w-14 shrink-0 rounded-md border border-border bg-white"
                      />
                    ) : (
                      <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-md border border-dashed border-border text-center text-xs text-text-muted">
                        Sin foto
                      </div>
                    )}
                    <div>
                      <p className="font-medium text-text">{row.productName}</p>
                      <p className="text-xs text-text-muted">
                        SKU {row.sku} · {row.color ?? "Sin color"}
                      </p>
                    </div>
                  </div>
                </td>
                <td className="px-3 py-2">{formatMoney(row.regularPrice)}</td>
                <td className="px-3 py-2 font-medium">
                  {row.newPrice === null ? (
                    <span className="text-text-muted">
                      {kind === "TWO_FOR_ONE" ? "Se define en el carrito" : "—"}
                    </span>
                  ) : (
                    <>
                      {formatMoney(row.newPrice)}
                      {row.discountPercent !== null && (
                        <span className="ml-2 text-xs text-success">−{row.discountPercent} %</span>
                      )}
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {allowMore && rows.length > shown && (
        <button
          type="button"
          onClick={() => setShown(shown + PAGE)}
          className="rounded-md border border-border px-3 py-1.5 text-sm font-medium text-text hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          Ver más ({rows.length - shown} restantes en esta muestra)
        </button>
      )}
    </div>
  );
}
