// Public API response contracts for the Etapa 1 catalog — the shape
// apps/api produces and apps/web consumes. Type-only (zero runtime
// footprint), never Prisma-generated types — see docs/API.md "Response
// contracts" and ADR-0015 for why this lives here instead of duplicated
// or redeclared in each app.

import type { VariantPricingDto } from "./promotions.js";
import type { StylePreference } from "./optical-profile.js";
import type { PublicLensTypeDto } from "./lens.js";

/** ADR-0028 — FRAME is eyewear; ACCESSORY is a case, cord, cleaner... */
export type ProductKind = "FRAME" | "ACCESSORY";

/** Palette tones (docs/COLORES.md). A variant lists the tones of its
 * physical piece, main tone first; empty = not classified yet. */
export type ColorTone =
  | "NEGRO"
  | "BLANCO"
  | "GRIS"
  | "PLATEADO"
  | "DORADO"
  | "MARRON"
  | "BEIGE"
  | "AZUL"
  | "CELESTE"
  | "VERDE"
  | "ROJO"
  | "ROSA"
  | "VIOLETA"
  | "AMARILLO"
  | "NARANJA"
  | "CAREY"
  | "MULTICOLOR"
  | "TRANSPARENTE"
  | "COMBINADO";
/** ADR-0028 — what an accessory is. */
export type AccessoryRole = "CASE" | "CORD" | "CUSTOM_CORD" | "CLEANER" | "OTHER";

export interface FrameMeasurements {
  lensWidth: number | null;
  bridgeWidth: number | null;
  templeLength: number | null;
  lensHeight: number | null;
  frameWidth: number | null;
}

export interface BrandRef {
  name: string;
  slug: string;
}

export interface CategoryRef {
  name: string;
  slug: string;
}

export interface ProductImageDto {
  publicId: string;
  alt: string;
  isPrimary: boolean;
}

export interface ProductListItem {
  name: string;
  slug: string;
  kind: ProductKind;
  /** ADR-0028: true when `price` is the lowest of several presentation
   * prices (shown as "Desde $X"). Always false for frames. */
  priceFrom: boolean;
  brand: BrandRef;
  category: CategoryRef;
  shape: string | null;
  styles: StylePreference[];
  price: number;
  frameMeasurements: FrameMeasurements;
  colors: string[];
  /** One swatch per distinct piece look (a two-tone frame is one swatch
   * with two tones); classified variants only. */
  colorSwatches: ColorTone[][];
  image: ProductImageDto | null;
  /**
   * Aggregate, not per-variant: true when at least one variant has
   * stock > 0. Never exposes exact counts on a listing — that stays
   * inventory data (see ProductDetail/ProductVariantDto's own
   * per-variant `inStock`), this is only "can a customer currently buy
   * something here at all." Additive field (Customer Experience V2) —
   * every existing consumer of ProductListItem still works unchanged.
   */
  inStock: boolean;
  /** RF-16: regular price struck through when `price` comes from an
   * unconditional automatic promotion; null otherwise. */
  compareAtPrice: number | null;
  discountPercent: number | null;
  /** RF-19: only on the cards of the promotions section
   * (`/products?category=promociones`), and only when a variant of the product
   * is really promoted (a product listed there just by its historical
   * association has none). `price`/`compareAtPrice`/`discountPercent` above are
   * then those of the best promoted variant, not of the cheapest one. */
  promotion?: ProductCardPromotionDto | null;
}

/** Badge of a promotions-section card. `label` is the public label or a
 * generic text — never the internal campaign name. */
export interface ProductCardPromotionDto {
  kind: "PERCENTAGE" | "FIXED_AMOUNT" | "TWO_FOR_ONE";
  label: string;
  /** true for 2x1: `price` is the regular price, not reduced; show it as a
   * condition ("2x1"), never as a unit discount. */
  conditional: boolean;
  endsAt: string | null;
  /** true when only some variants (colors) of the product carry the
   * promotion: show "En colores seleccionados". */
  selectedVariantsOnly: boolean;
}

export interface ProductVariantDto {
  id: string;
  color: string | null;
  material: string | null;
  /** Accessory presentation (e.g. a cleaner's size); null for frames. */
  label: string | null;
  /** Palette tones of this piece, main first; [] = not classified yet. */
  colorTones: ColorTone[];
  sku: string;
  price: number;
  inStock: boolean;
  images: ProductImageDto[];
  /** RF-16: regular, promotional, transfer and installment prices, computed
   * by the API. `price` stays the regular price for older consumers. */
  pricing: VariantPricingDto;
  /** min(stock, 10): the most a buyer may choose. Never a higher stock figure. */
  maxQuantity: number;
  /** Model code derived from the SKU (lib/model-code.ts), for the WhatsApp inquiry. */
  modelCode: string | null;
}

export interface ProductDetail {
  name: string;
  slug: string;
  kind: ProductKind;
  /** Null for frames. */
  accessoryRole: AccessoryRole | null;
  brand: BrandRef;
  category: CategoryRef;
  shape: string | null;
  styles: StylePreference[];
  price: number;
  frameMeasurements: FrameMeasurements;
  variants: ProductVariantDto[];
  /**
   * Lens types this frame can be configured with (ADR-0023), in display
   * order. Empty for every product without explicit lens compatibility —
   * the product detail then renders exactly as before. Additive field.
   */
  lensTypes: PublicLensTypeDto[];
}

export interface BrandSummary {
  name: string;
  slug: string;
  logoPublicId: string | null;
  description: string | null;
  productCount: number;
}

export interface CategorySummary {
  name: string;
  slug: string;
  productCount: number;
}

export interface BranchSummary {
  /** Needed by checkout to pick a pickup branch (Payments V1). */
  id: string;
  name: string;
  address: string;
  phone: string | null;
  whatsapp: string | null;
  hours: unknown;
  lat: number | null;
  lng: number | null;
  googleMapsUrl: string | null;
}

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface Paginated<T> {
  data: T[];
  pagination: PaginationMeta;
}

/** GET /api/products/colors — palette tones with public frames. */
export interface PublicColorOptionDto {
  tone: ColorTone;
  count: number;
}
