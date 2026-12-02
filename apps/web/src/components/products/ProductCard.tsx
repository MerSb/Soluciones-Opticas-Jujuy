import { Link } from "react-router-dom";
import type { ProductListItem } from "@soluciones-opticas/shared";
import { ProductImage } from "./ProductImage";
import { ColorSwatchList } from "./ColorSwatchList";
import { FavoriteButton } from "./FavoriteButton";
import { formatPrice } from "../../lib/format-price";
import { DiscountBadge } from "./PriceBlock";
import { CLOUDINARY_WIDTHS } from "../../lib/cloudinary";

// Common to every context this card appears in (catalog, favorites,
// related, recommendations) — per Customer Experience V2, an
// improvement that's genuinely universal belongs directly on
// ProductCard rather than as a per-context wrapper concern.
export function ProductCard({
  product,
  priority = false,
}: {
  product: ProductListItem;
  /** First cards of a grid: their photo is likely the page's LCP. */
  priority?: boolean;
}) {
  const sizeSummary = buildSizeSummary(product.frameMeasurements);
  // Accessories (e.g. upright cleaner bottles) are shown whole — contain,
  // on white — and frames keep the full-bleed photo; both get the same
  // hover zoom, which only ever enlarges the photo inside its own frame.
  const isAccessory = product.kind === "ACCESSORY";

  return (
    // The favorite button lives as a sibling of the <Link>, not nested
    // inside it — a <button> inside an <a> is invalid HTML (nested
    // interactive content) and breaks keyboard/AT navigation, so this
    // wraps both in a plain positioned <div> instead.
    <div className="group relative overflow-hidden rounded-lg border border-border bg-surface-muted shadow-soft transition-[transform,box-shadow,border-color] duration-200 hover:border-primary hover:shadow-elevated focus-within:border-primary motion-safe:hover:-translate-y-1">
      <FavoriteButton slug={product.slug} className="absolute right-3 top-3 z-10" />
      {!product.inStock && (
        <span className="absolute left-3 top-3 z-10 rounded-full bg-surface/90 px-2.5 py-1 text-xs font-medium text-text-muted shadow-soft">
          Sin stock
        </span>
      )}
      <Link to={productPath(product)} className="block">
        {/* Hover zoom: the photo grows 8% inside its frame (the frame
            clips it, so text, price, favorite and the card's size never
            move). At 8% a "contain" accessory only grows into its 4%
            white padding — the bottle or case stays whole. Same image
            and srcset as before (no extra download); off with
            prefers-reduced-motion. Falls back to the branded placeholder
            when there's no image, no Cloudinary config, or a load error. */}
        <ProductImage
          publicId={product.image?.publicId ?? null}
          alt={product.image?.alt ?? product.name}
          widths={CLOUDINARY_WIDTHS.card}
          sizes="(min-width: 1280px) 33vw, (min-width: 640px) 50vw, 100vw"
          aspectRatio="4 / 3"
          fit={isAccessory ? "contain" : "cover"}
          priority={priority}
          className="w-full"
          imgClassName={CARD_ZOOM}
        />
        <div className="p-4">
          <p className="text-xs uppercase tracking-wide text-text-muted">{product.brand.name}</p>
          <h3 className="mt-1 font-display text-base font-semibold text-text">{product.name}</h3>
          {product.promotion && <PromotionChip promotion={product.promotion} />}
          {product.compareAtPrice != null && (
            <p className="mt-2 text-sm text-text-muted">
              <span className="sr-only">Precio regular: </span>
              <s>{formatPrice(product.compareAtPrice)}</s>
            </p>
          )}
          <p
            className={`flex flex-wrap items-center gap-x-2 gap-y-1 text-lg font-bold text-primary ${
              product.compareAtPrice != null ? "mt-0.5" : "mt-2"
            }`}
          >
            <span>
              {product.priceFrom && <span className="text-sm font-medium">Desde </span>}
              {formatPrice(product.price)}
            </span>
            {product.compareAtPrice != null && product.discountPercent != null && (
              <DiscountBadge percent={product.discountPercent} />
            )}
          </p>
          {sizeSummary && <p className="mt-1 text-xs text-text-muted">{sizeSummary}</p>}
          <ColorSwatchList colors={product.colors} swatches={product.colorSwatches} />
        </div>
      </Link>
    </div>
  );
}

// RF-19: only the promotions section cards carry `promotion`. The label is
// the public one from the API. A 2x1 is a condition: its price is the regular
// one (no strike-through, no discount badge — the API sends neither).
function PromotionChip({ promotion }: { promotion: NonNullable<ProductListItem["promotion"]> }) {
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
      <span
        data-testid="promotion-badge"
        className="inline-flex rounded-full bg-primary px-2.5 py-0.5 text-xs font-bold uppercase tracking-wide text-surface-muted"
      >
        {promotion.label}
      </span>
      {promotion.selectedVariantsOnly && (
        <span className="text-xs text-text-muted">En colores seleccionados</span>
      )}
    </div>
  );
}

const CARD_ZOOM =
  "motion-safe:transition-transform motion-safe:duration-500 motion-safe:ease-out motion-safe:group-hover:scale-[1.08]";

// ADR-0028: accessories live under /accesorios (same product page).
export function productPath(product: Pick<ProductListItem, "slug" | "kind">): string {
  return product.kind === "ACCESSORY" ? `/accesorios/${product.slug}` : `/products/${product.slug}`;
}

function buildSizeSummary(measurements: ProductListItem["frameMeasurements"]): string | null {
  const { lensWidth, bridgeWidth, templeLength } = measurements;
  if (lensWidth == null || bridgeWidth == null || templeLength == null) return null;
  return `${lensWidth}-${bridgeWidth}-${templeLength} mm`;
}
