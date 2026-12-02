import type { CartLine } from "../../lib/cart/cart";
import { CLOUDINARY_WIDTHS } from "../../lib/cloudinary";
import { ProductImage } from "../products/ProductImage";
import { CUSTOM_GRADUATION_LABEL } from "../../lib/lens-configuration";

// What was configured, in words — shared by the cart page and the
// checkout summary so both describe a line identically.
export function CartLineDetails({ line }: { line: CartLine }) {
  const variant = [line.variantColor, line.variantMaterial].filter(Boolean).join(" · ");
  return (
    <dl className="mt-1 space-y-0.5 text-sm text-text-muted">
      {variant && (
        <div>
          <dt className="sr-only">Variante</dt>
          <dd>{variant}</dd>
        </div>
      )}
      <div>
        <dt className="sr-only">SKU</dt>
        <dd className="text-xs">SKU {line.variantSku}</dd>
      </div>
      <div>
        <dt className="sr-only">Cristales</dt>
        <dd>
          {line.lensTypeName
            ? `Cristales: ${line.lensTypeName}${line.lensOptionName ? ` — ${line.lensOptionName}` : ""}`
            : "Sin cristales (solo armazón)"}
        </dd>
      </div>
      {line.graduationMode === "CUSTOM" && (
        <div>
          <dt className="sr-only">Graduación</dt>
          <dd className="font-medium text-primary">{CUSTOM_GRADUATION_LABEL}</dd>
        </div>
      )}
    </dl>
  );
}

/** The photo of the exact variant added to the cart (RF-06), same public_id
 * and widths the admin thumbnails already use — no new transformation. */
export function CartLinePhoto({ line, size = "sm" }: { line: CartLine; size?: "sm" | "md" }) {
  const box = size === "md" ? "w-20 sm:w-24" : "w-16";
  return line.imagePublicId ? (
    <ProductImage
      publicId={line.imagePublicId}
      alt={`${line.productName}${line.variantColor ? `, ${line.variantColor}` : ""}`}
      widths={CLOUDINARY_WIDTHS.adminThumbnail}
      sizes="96px"
      aspectRatio="1 / 1"
      fit="contain"
      className={`${box} shrink-0 rounded-lg border border-border`}
    />
  ) : (
    <div
      aria-hidden="true"
      className={`${box} flex aspect-square shrink-0 items-center justify-center rounded-lg border border-dashed border-border text-xs text-text-muted`}
    >
      Sin foto
    </div>
  );
}
