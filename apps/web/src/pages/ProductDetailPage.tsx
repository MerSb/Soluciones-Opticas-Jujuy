import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import type { ProductVariantDto } from "@soluciones-opticas/shared";
import { SeoHead } from "../components/ui/SeoHead";
import { Container } from "../components/ui/Container";
import { StatusMessage } from "../components/ui/StatusMessage";
import { Breadcrumbs } from "../components/ui/Breadcrumbs";
import { breadcrumbJsonLd, productJsonLd } from "../lib/seo";
import { WhatsAppButton } from "../components/ui/WhatsAppButton";
import { ProductGallery } from "../components/products/ProductGallery";
import { FavoriteButton } from "../components/products/FavoriteButton";
import { VariantSelector, variantDisplayName } from "../components/products/VariantSelector";
import { MeasurementsTable } from "../components/products/MeasurementsTable";
import { RelatedProductsSection } from "../components/products/RelatedProductsSection";
import { ProductMatchSection } from "../components/recommendations/ProductMatchSection";
import { LensInquiry } from "../components/products/LensInquiry";
import { PriceBlock } from "../components/products/PriceBlock";
import { pricingOf } from "../lib/variant-pricing";
import {
  FrameIncludedAccessories,
  type IncludedAccessoriesSummary,
} from "../components/products/FrameIncludedAccessories";
import { EMPTY_ACCESSORY_CHOICE, type AccessoryChoice } from "../lib/included-accessories";
import { AddToCartSection } from "../components/products/AddToCartSection";
import { useProductQuery, isNotFoundError } from "../services/queries/products";
import { formatPrice } from "../lib/format-price";
import { buildProductInquiryMessage } from "../lib/whatsapp";
import { FRAME_ONLY_SELECTION, type LensSelection } from "../lib/lens-configuration";
import { buildCloudinaryUrl } from "../lib/cloudinary";
import { STYLE_PREFERENCE_OPTIONS } from "../lib/optical-profile-taxonomy";
import { track } from "../lib/analytics";

// `product.shape`/`variant.material` are free text (never a forced
// enum — see ADR-0019/ADR-0020's normalization reasoning, which is a
// backend scoring concern, not a display one). Capitalized as-is
// rather than guessed at against the recommendation engine's own
// synonym table — showing exactly what was entered is more honest than
// a display-only remapping that could silently disagree with it.
function capitalizeFirst(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/** True below Tailwind's `sm` (640 px): the layout where the buy block goes
 * first. Without matchMedia (tests, old engines) the desktop order stays. */
function usePhoneLayout(): boolean {
  const query = "(max-width: 639.98px)";
  const [phone, setPhone] = useState(
    () => typeof window !== "undefined" && window.matchMedia?.(query).matches === true,
  );
  useEffect(() => {
    const media = window.matchMedia?.(query);
    if (!media) return;
    const update = () => setPhone(media.matches);
    update();
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, []);
  return phone;
}

export function ProductDetailPage() {
  const { slug } = useParams<{ slug: string }>();
  const { data: product, isLoading, isError, error } = useProductQuery(slug);
  const [selectedVariantId, setSelectedVariantId] = useState<string | null>(null);
  const viewedSlug = product?.slug;
  const viewedKind = product?.kind;
  useEffect(() => {
    if (viewedSlug) {
      track({
        name: "view_item",
        params: { item_id: viewedSlug, item_category: viewedKind ?? "FRAME" },
      });
    }
  }, [viewedSlug, viewedKind]);
  // Lenses are shown as compatibility only (LensCompatibility): the page
  // quotes and asks about the frame alone.
  const lensSelection: LensSelection = FRAME_ONLY_SELECTION;
  // ADR-0028 Phase 2 — included case/cord choice and its quoted summary.
  const [accessoryChoice, setAccessoryChoice] = useState<AccessoryChoice>(EMPTY_ACCESSORY_CHOICE);
  const [accessorySummary, setAccessorySummary] = useState<IncludedAccessoriesSummary | null>(null);
  // RF-16: room at the bottom while the phone's fixed purchase bar shows.
  const [stickyBar, setStickyBar] = useState(false);
  const onStickyChange = useCallback((visible: boolean) => setStickyBar(visible), []);
  const phone = usePhoneLayout();

  if (isLoading) {
    return (
      <Container className="py-12">
        <ProductDetailSkeleton />
      </Container>
    );
  }

  if (isError) {
    if (isNotFoundError(error)) {
      return (
        <Container className="py-16">
          <SeoHead noIndex title="Producto no encontrado" />
          <StatusMessage
            variant="not-found"
            heading="Producto no encontrado"
            message="Este producto ya no está disponible o la dirección cambió."
            action={
              <div className="flex flex-wrap items-center justify-center gap-4">
                <Link
                  to="/products"
                  className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-surface hover:bg-primary-dark"
                >
                  Volver al catálogo
                </Link>
                <Link to="/" className="text-sm text-text-muted hover:text-primary">
                  Ir al inicio
                </Link>
              </div>
            }
          />
        </Container>
      );
    }

    return (
      <Container className="py-16">
        <StatusMessage
          variant="error"
          message="No pudimos cargar este producto. Probá de nuevo más tarde."
        />
      </Container>
    );
  }

  if (!product || !slug) return null;

  // Defensive, not expected in practice — every product in the schema
  // ships with at least one variant (ADR-0004) — but TypeScript can't
  // know that from the response type alone.
  const firstVariant = product.variants[0];
  if (!firstVariant) {
    return (
      <Container className="py-16">
        <StatusMessage
          variant="error"
          message="Este producto no tiene datos de variante disponibles."
        />
      </Container>
    );
  }

  const selectedVariant: ProductVariantDto =
    product.variants.find((variant) => variant.id === selectedVariantId) ?? firstVariant;

  // ADR-0028: an accessory color without its own photos keeps the
  // product's general photo (from the first variant that has one), said
  // as such — never recolored. Frames keep their per-variant gallery.
  const generalPhotoFallback = isAccessoryKind(product.kind) && selectedVariant.images.length === 0;
  const galleryImages = generalPhotoFallback
    ? (product.variants.find((variant) => variant.images.length > 0)?.images ?? [])
    : selectedVariant.images;

  const primaryImage =
    selectedVariant.images.find((image) => image.isPrimary) ?? selectedVariant.images[0];
  const ogImage = primaryImage
    ? (buildCloudinaryUrl(primaryImage.publicId, { width: 1200 }) ?? undefined)
    : undefined;

  // `?? []` guards a web deploy that reaches an API not yet serving the
  // field (ADR-0023 is additive; the API is deployed first).
  const lensTypes = product.lensTypes ?? [];
  // ADR-0028: an accessory page has no optical sections (measurements,
  // personalized match, related frames). `?? "FRAME"` tolerates an API
  // that doesn't send the field yet.
  const isAccessory = (product.kind ?? "FRAME") === "ACCESSORY";

  const whatsappMessage = buildProductInquiryMessage({
    productName: product.name,
    brandName: product.brand.name,
    color: selectedVariant.color,
    presentation: isAccessory ? selectedVariant.label : null,
    isAccessory,
    productUrl: typeof window !== "undefined" ? window.location.href : null,
    lens: null,
    includedAccessories: isAccessory ? null : accessorySummary,
  });

  const productPagePath = isAccessory ? `/accesorios/${product.slug}` : `/products/${product.slug}`;
  const breadcrumbItems: { label: string; to?: string }[] = isAccessory
    ? [
        { label: "Inicio", to: "/" },
        { label: "Accesorios", to: "/accesorios" },
        { label: product.name },
      ]
    : [
        { label: "Inicio", to: "/" },
        { label: "Anteojos", to: "/products" },
        {
          label: product.category.name,
          to: `/products?category=${product.category.slug}`,
        },
        { label: product.name },
      ];
  // Structured data: the product's real photos (primary first), price and
  // availability — never ratings or invented facts (lib/seo.ts).
  const productImageUrls = product.variants
    .flatMap((variant) =>
      [...variant.images].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary)),
    )
    .map((image) => buildCloudinaryUrl(image.publicId, { width: 1200 }))
    .filter((url): url is string => Boolean(url));

  // The same two blocks in one order or the other (keyed: no remount).
  const accessories = isAccessory ? null : (
    <FrameIncludedAccessoriesSlot key="accessories">
      <FrameIncludedAccessories
        slug={product.slug}
        variantId={selectedVariant.id}
        lensTypes={lensTypes}
        lensSelection={lensSelection}
        choice={accessoryChoice}
        onChange={setAccessoryChoice}
        onSummary={setAccessorySummary}
      />
    </FrameIncludedAccessoriesSlot>
  );
  const addToCart = (
    <div key="add-to-cart">
      <AddToCartSection
        product={product}
        variant={selectedVariant}
        lensTypes={lensTypes}
        selection={lensSelection}
        onStickyChange={onStickyChange}
      />
    </div>
  );

  return (
    <>
      <SeoHead
        title={product.name}
        description={
          isAccessory
            ? `${product.name} — ${formatPrice(product.price)}. Accesorio disponible en Soluciones Ópticas.`
            : `${product.name} de ${product.brand.name} — ${formatPrice(product.price)}. Disponible en Soluciones Ópticas.`
        }
        canonicalPath={productPagePath}
        ogImage={ogImage}
        ogType="product"
        jsonLd={[
          productJsonLd(product, productPagePath, productImageUrls),
          breadcrumbJsonLd(
            breadcrumbItems
              .filter((item) => item.to)
              .map((item) => ({ name: item.label, path: item.to! }))
              .concat([{ name: product.name, path: productPagePath }]),
          ),
        ]}
      />
      <Container className={`py-2 sm:py-4 lg:py-12 ${stickyBar ? "pb-28 lg:pb-12" : ""}`}>
        {/* Phones: one compact line (the current page is cut with «…»
            instead of wrapping to a second row). */}
        <div className="max-sm:[&_ol]:flex-nowrap max-sm:[&_ol]:gap-1.5 max-sm:[&_ol]:text-xs max-sm:[&_li]:gap-1.5 max-sm:[&_li]:whitespace-nowrap max-sm:[&_li:last-child]:min-w-0 max-sm:[&_li:last-child>span]:truncate">
          <Breadcrumbs items={breadcrumbItems} />
        </div>

        <div className="mt-2 grid grid-cols-1 gap-3 sm:mt-3 sm:gap-5 lg:mt-6 lg:gap-10 lg:grid-cols-2">
          <div>
            <ProductGallery images={galleryImages} fit={isAccessory ? "contain" : "cover"} />
            {generalPhotoFallback && galleryImages.length > 0 && (
              <p className="mt-2 text-sm text-text-muted">
                Foto general del producto: el color puede variar.
              </p>
            )}
          </div>

          <div>
            {/* Wraps on very narrow screens so "Agregar a favoritos" never overflows. */}
            <div className="flex items-start justify-between gap-3 sm:flex-wrap sm:gap-4">
              <div className="min-w-0">
                <p className="text-xs uppercase tracking-wide text-text-muted sm:text-sm">
                  {product.brand.name}
                </p>
                <h1 className="font-display text-xl font-semibold leading-tight text-text sm:mt-1 sm:text-3xl">
                  {product.name}
                </h1>
              </div>
              <FavoriteButton slug={product.slug} variant="labeled" className="shrink-0" />
            </div>

            <PriceBlock pricing={pricingOf(selectedVariant)} />

            {product.variants.length > 1 && (
              <div className="mt-3 sm:mt-6">
                <VariantSelector
                  variants={product.variants}
                  selected={selectedVariant}
                  onSelect={(variant) => {
                    setSelectedVariantId(variant.id);
                    track({
                      name: "select_variant",
                      params: { item_id: product.slug, variant: variantDisplayName(variant) },
                    });
                  }}
                  showAvailability={isAccessory}
                />
              </div>
            )}

            <p className="mt-2 flex items-center gap-2 text-sm sm:mt-4">
              <span
                aria-hidden="true"
                className={`h-2 w-2 rounded-full ${selectedVariant.inStock ? "bg-success" : "bg-danger"}`}
              />
              <span className={selectedVariant.inStock ? "text-success" : "text-danger"}>
                {selectedVariant.inStock ? "Disponible" : "Sin stock"}
              </span>
            </p>

            {/* Purchase block (Payments V1 — Phase C): the cart is the
                primary action; WhatsApp stays as the secondary way to ask
                before buying. */}
            <section
              aria-label="Comprar"
              className="mt-3 flex flex-col gap-3 border-t border-border pt-3 sm:mt-8 sm:gap-5 sm:pt-6"
            >
              {/* Phones: the buy action goes first so price and button stay
                  above the fold. The DOM is reordered (not only the visual
                  order), so Tab follows what the buyer sees. */}
              {phone ? [addToCart, accessories] : [accessories, addToCart]}
              {!isAccessory && (
                <LensInquiry
                  lensTypes={lensTypes}
                  context={{
                    productName: product.name,
                    brandName: product.brand.name,
                    modelCode: selectedVariant.modelCode ?? null,
                    color: selectedVariant.color,
                    sku: selectedVariant.sku,
                    productUrl: typeof window !== "undefined" ? window.location.href : null,
                  }}
                />
              )}
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-sm text-text-muted">¿Preferís consultar antes?</span>
                <WhatsAppButton message={whatsappMessage}>Consultar por WhatsApp</WhatsAppButton>
              </div>
            </section>

            {/* Product attributes — only ever the ones that actually
                have data (§1: never render null/undefined/""/[]). */}
            {(product.shape ||
              selectedVariant.material ||
              product.styles.length > 0 ||
              (isAccessory && selectedVariant.label)) && (
              <dl className="mt-6 flex flex-wrap gap-x-6 gap-y-1 text-sm">
                {isAccessory && selectedVariant.label && (
                  <div className="flex gap-1.5">
                    <dt className="text-text-muted">Presentación:</dt>
                    <dd className="text-text">{selectedVariant.label}</dd>
                  </div>
                )}
                {product.shape && (
                  <div className="flex gap-1.5">
                    <dt className="text-text-muted">Forma:</dt>
                    <dd className="text-text">{capitalizeFirst(product.shape)}</dd>
                  </div>
                )}
                {selectedVariant.material && (
                  <div className="flex gap-1.5">
                    <dt className="text-text-muted">Material:</dt>
                    <dd className="text-text">{capitalizeFirst(selectedVariant.material)}</dd>
                  </div>
                )}
                {product.styles.length > 0 && (
                  <div className="flex gap-1.5">
                    <dt className="text-text-muted">Estilo:</dt>
                    <dd className="text-text">
                      {product.styles
                        .map(
                          (style) =>
                            STYLE_PREFERENCE_OPTIONS.find((option) => option.value === style)
                              ?.label ?? style,
                        )
                        .join(", ")}
                    </dd>
                  </div>
                )}
              </dl>
            )}

            {!isAccessory && (
              <div className="mt-8 border-t border-border pt-6">
                <MeasurementsTable measurements={product.frameMeasurements} />
              </div>
            )}

            {!isAccessory && <ProductMatchSection slug={slug} />}
          </div>
        </div>

        {!isAccessory && <RelatedProductsSection slug={slug} />}
      </Container>
    </>
  );
}

// Spacing/divider only around a rendered accessories section (it renders
// nothing until the store has set up a case or a cord).
function FrameIncludedAccessoriesSlot({ children }: { children: ReactNode }) {
  return (
    <div
      data-slot="included-accessories"
      className="border-t border-border pt-4 empty:hidden sm:pt-6"
    >
      {children}
    </div>
  );
}

function ProductDetailSkeleton() {
  return (
    <div className="grid grid-cols-1 gap-10 lg:grid-cols-2" aria-hidden="true">
      <div className="aspect-[4/3] w-full animate-pulse rounded-lg bg-surface-muted lg:aspect-square" />
      <div className="space-y-4">
        <div className="h-3 w-24 animate-pulse rounded bg-surface-muted" />
        <div className="h-8 w-2/3 animate-pulse rounded bg-surface-muted" />
        <div className="h-6 w-32 animate-pulse rounded bg-surface-muted" />
        <div className="h-10 w-full animate-pulse rounded bg-surface-muted" />
      </div>
    </div>
  );
}

// `?? "FRAME"` tolerates an API that doesn't send the field yet.
function isAccessoryKind(kind: string | undefined): boolean {
  return (kind ?? "FRAME") === "ACCESSORY";
}
