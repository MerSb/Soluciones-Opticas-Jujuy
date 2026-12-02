import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type {
  PromotionCatalogQuery,
  PromotionCatalogRowDto,
  PromotionFacetDto,
} from "@soluciones-opticas/shared";
import { ColorToneDot } from "../../../components/products/ColorToneDot";
import {
  MultiSelectCombobox,
  type MultiSelectOption,
} from "../../../components/forms/MultiSelectCombobox";
import { ProductImage } from "../../../components/products/ProductImage";
import { ImageGalleryLightbox } from "../../../components/products/ImageGalleryLightbox";
import { MagnifierIcon } from "../../../components/products/ProductImageZoom";
import {
  CLOUDINARY_WIDTHS,
  buildCloudinaryUrl,
  buildCloudinaryZoomUrl,
} from "../../../lib/cloudinary";
import { ApiClientError } from "../../../services/api-client";
import { useAdminBrandsQuery, useAdminCategoriesQuery } from "../../../services/queries/admin";
import {
  CATALOG_PAGE_SIZE,
  fetchCatalogIds,
  fetchCatalogRowsByIds,
  usePromotionCatalogQuery,
  usePromotionFacetsQuery,
} from "../../../services/queries/admin-promotions";
import { ConfirmDialog } from "./ConfirmDialog";
import {
  formatMoney,
  selectionCounterText,
  selectionIsEmpty,
  type GroupSelection,
} from "./promotion-format";

// The bulk selector (docs/PROMOCIONES.md §9): find variants by name, SKU,
// model, brand, category, color, price or availability, and mark them one
// by one, by product, by page or all the filtered ones. The selection lives
// in the parent (one per group) and is never touched by searching, paging,
// filtering or by opening a photo.

const FIELD =
  "rounded-md border border-border bg-surface-muted px-3 py-2 text-sm text-text placeholder:text-text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary";
const BTN =
  "rounded-md border border-border px-3 py-1.5 text-sm font-medium text-text hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-60";

interface Draft {
  q: string;
  sku: string;
  modelCode: string;
  brandIds: string[];
  categoryIds: string[];
  colors: string[];
  materials: string[];
  minPrice: string;
  maxPrice: string;
  availability: "" | "IN_STOCK" | "OUT_OF_STOCK";
}

const EMPTY_DRAFT: Draft = {
  q: "",
  sku: "",
  modelCode: "",
  brandIds: [],
  categoryIds: [],
  colors: [],
  materials: [],
  minPrice: "",
  maxPrice: "",
  availability: "",
};

function toFilters(draft: Draft): PromotionCatalogQuery {
  const price = (text: string) => {
    const n = Number(text.replace(",", "."));
    return text.trim() !== "" && Number.isFinite(n) && n >= 0 ? n : undefined;
  };
  return {
    q: draft.q.trim() || undefined,
    sku: draft.sku.trim() || undefined,
    modelCode: draft.modelCode.trim() || undefined,
    brandIds: draft.brandIds.length ? draft.brandIds : undefined,
    categoryIds: draft.categoryIds.length ? draft.categoryIds : undefined,
    colors: draft.colors.length ? draft.colors : undefined,
    materials: draft.materials.length ? draft.materials : undefined,
    minPrice: price(draft.minPrice),
    maxPrice: price(draft.maxPrice),
    availability: draft.availability || undefined,
  };
}

function facetOptions(
  facets: readonly PromotionFacetDto[] | undefined,
  noneLabel: string,
): MultiSelectOption[] {
  return (facets ?? []).map((facet) => ({
    value: facet.key,
    label: facet.key === "__none__" ? noneLabel : facet.label,
    count: facet.variants,
    swatch: facet.tone ? <ColorToneDot tones={[facet.tone]} /> : undefined,
  }));
}

function rowCaption(row: PromotionCatalogRowDto): string {
  return [
    `SKU ${row.sku}`,
    row.modelCode ? `Modelo ${row.modelCode}` : null,
    row.color ? `Color ${row.color}` : "Sin color",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function VariantBulkSelector({
  selection,
  onChange,
  groupLabel,
  takenElsewhere,
}: {
  selection: GroupSelection;
  onChange: (next: GroupSelection) => void;
  /** E.g. «10 %»: which group this selection feeds. */
  groupLabel: string;
  /** variantId → label of another group that already has it. */
  takenElsewhere: Readonly<Record<string, string>>;
}) {
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [applied, setApplied] = useState<Draft>(EMPTY_DRAFT);
  const [page, setPage] = useState(1);
  const [onlySelected, setOnlySelected] = useState(false);
  const [onlyRows, setOnlyRows] = useState<PromotionCatalogRowDto[]>([]);
  const [onlyPage, setOnlyPage] = useState(1);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [viewing, setViewing] = useState<{
    row: PromotionCatalogRowDto;
    placeholder: string | null;
  } | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const viewTrigger = useRef<HTMLElement | null>(null);

  const latest = useRef(selection);
  useEffect(() => {
    latest.current = selection;
  });

  const brands = useAdminBrandsQuery();
  const categories = useAdminCategoriesQuery();
  const facets = usePromotionFacetsQuery();
  const colorOptions = useMemo(
    () => facetOptions(facets.data?.colors, "Sin color cargado"),
    [facets.data],
  );
  const materialOptions = useMemo(
    () => facetOptions(facets.data?.materials, "Sin material cargado"),
    [facets.data],
  );
  const brandOptions = useMemo<MultiSelectOption[]>(
    () =>
      (brands.data ?? []).filter((b) => !b.deletedAt).map((b) => ({ value: b.id, label: b.name })),
    [brands.data],
  );
  const categoryOptions = useMemo<MultiSelectOption[]>(
    () =>
      (categories.data ?? [])
        .filter((c) => !c.deletedAt)
        .map((c) => ({ value: c.id, label: c.name })),
    [categories.data],
  );
  const filters: PromotionCatalogQuery = { ...toFilters(applied), page };
  const catalog = usePromotionCatalogQuery(filters, !onlySelected);

  const selectedIds = Object.keys(selection.variants);
  const onlyVisible = onlyRows.filter((row) => selection.variants[row.variantId]);
  const onlyPages = Math.max(1, Math.ceil(onlyVisible.length / CATALOG_PAGE_SIZE));
  const pageRows: PromotionCatalogRowDto[] = onlySelected
    ? onlyVisible.slice((onlyPage - 1) * CATALOG_PAGE_SIZE, onlyPage * CATALOG_PAGE_SIZE)
    : (catalog.data?.rows ?? []);
  const total = catalog.data?.total ?? 0;
  const totalPages = onlySelected ? onlyPages : Math.max(1, Math.ceil(total / CATALOG_PAGE_SIZE));
  const currentPage = onlySelected ? onlyPage : page;

  function update(mutate: (draftSelection: GroupSelection) => void) {
    const next: GroupSelection = {
      variants: { ...latest.current.variants },
      wholeProducts: { ...latest.current.wholeProducts },
    };
    mutate(next);
    latest.current = next;
    onChange(next);
  }

  function toggleVariant(row: PromotionCatalogRowDto) {
    if (selection.wholeProducts[row.productId]) return;
    update((next) => {
      if (next.variants[row.variantId]) delete next.variants[row.variantId];
      else next.variants[row.variantId] = row.productId;
    });
  }

  function toggleWholeProduct(row: PromotionCatalogRowDto) {
    update((next) => {
      if (next.wholeProducts[row.productId]) {
        delete next.wholeProducts[row.productId];
        for (const sibling of pageRows) {
          if (sibling.productId === row.productId) delete next.variants[sibling.variantId];
        }
      } else {
        next.wholeProducts[row.productId] = true;
        for (const sibling of pageRows) {
          if (sibling.productId === row.productId)
            next.variants[sibling.variantId] = sibling.productId;
        }
      }
    });
  }

  function selectPage() {
    update((next) => {
      for (const row of pageRows) next.variants[row.variantId] = row.productId;
    });
    setNotice(`Se marcaron las ${pageRows.length} variantes de esta página.`);
  }

  function deselectPage() {
    update((next) => {
      for (const row of pageRows) {
        if (!next.wholeProducts[row.productId]) delete next.variants[row.variantId];
      }
    });
    setNotice("Se desmarcaron las variantes de esta página.");
  }

  async function selectAllFiltered() {
    setBusy("Buscando todos los resultados…");
    setProblem(null);
    setNotice(null);
    try {
      const ids = await fetchCatalogIds(toFilters(applied));
      // Product of each id: needed for the «de M productos» counter.
      const missing = ids.variantIds.filter((id) => !latest.current.variants[id]);
      const rows = await fetchCatalogRowsByIds(missing);
      update((next) => {
        for (const row of rows) next.variants[row.variantId] = row.productId;
      });
      setNotice(
        ids.truncated
          ? `Se marcaron ${ids.variantIds.length} variantes, que es el máximo por vez. Hay más resultados: afiná los filtros y repetí.`
          : `Se marcaron los ${ids.variantIds.length} resultados filtrados (${ids.productCount} productos).`,
      );
    } catch (error) {
      setProblem(
        error instanceof ApiClientError ? error.message : "No pudimos seleccionar los resultados.",
      );
    } finally {
      setBusy(null);
    }
  }

  async function showOnlySelected() {
    setBusy("Cargando la selección…");
    setProblem(null);
    try {
      setOnlyRows(await fetchCatalogRowsByIds(Object.keys(latest.current.variants)));
      setOnlyPage(1);
      setOnlySelected(true);
    } catch (error) {
      setProblem(
        error instanceof ApiClientError ? error.message : "No pudimos cargar la selección.",
      );
    } finally {
      setBusy(null);
    }
  }

  function applyFilters(event: FormEvent) {
    event.preventDefault();
    setApplied(draft);
    setPage(1);
    setOnlySelected(false);
    setNotice(null);
  }

  function clearFilters() {
    setDraft(EMPTY_DRAFT);
    setApplied(EMPTY_DRAFT);
    setPage(1);
    setOnlySelected(false);
  }

  const counts = { page: pageRows.length };
  const everyPageRowSelected =
    pageRows.length > 0 &&
    pageRows.every(
      (row) => selection.variants[row.variantId] || selection.wholeProducts[row.productId],
    );

  return (
    <div className="space-y-4">
      <form
        onSubmit={applyFilters}
        aria-label="Buscar anteojos"
        className="space-y-3 rounded-lg border border-border p-3"
      >
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            Nombre
            <input
              type="search"
              value={draft.q}
              onChange={(e) => setDraft({ ...draft, q: e.target.value })}
              className={FIELD}
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            SKU completo
            <input
              type="text"
              value={draft.sku}
              onChange={(e) => setDraft({ ...draft, sku: e.target.value })}
              className={FIELD}
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            Código de modelo
            <input
              type="text"
              value={draft.modelCode}
              onChange={(e) => setDraft({ ...draft, modelCode: e.target.value })}
              className={FIELD}
            />
          </label>
          <MultiSelectCombobox
            label="Color"
            options={colorOptions}
            value={draft.colors}
            onChange={(colors) => setDraft({ ...draft, colors })}
            loading={facets.isLoading}
          />
          <MultiSelectCombobox
            label="Material"
            options={materialOptions}
            value={draft.materials}
            onChange={(materials) => setDraft({ ...draft, materials })}
            loading={facets.isLoading}
          />
          <MultiSelectCombobox
            label="Marca"
            options={brandOptions}
            value={draft.brandIds}
            onChange={(brandIds) => setDraft({ ...draft, brandIds })}
            loading={brands.isLoading}
          />
          <MultiSelectCombobox
            label="Categoría"
            options={categoryOptions}
            value={draft.categoryIds}
            onChange={(categoryIds) => setDraft({ ...draft, categoryIds })}
            loading={categories.isLoading}
          />
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            Precio mínimo
            <input
              type="text"
              inputMode="decimal"
              value={draft.minPrice}
              onChange={(e) => setDraft({ ...draft, minPrice: e.target.value })}
              className={FIELD}
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            Precio máximo
            <input
              type="text"
              inputMode="decimal"
              value={draft.maxPrice}
              onChange={(e) => setDraft({ ...draft, maxPrice: e.target.value })}
              className={FIELD}
            />
          </label>
          <label className="flex flex-col gap-1 text-xs text-text-muted">
            Disponibilidad
            <select
              value={draft.availability}
              onChange={(e) =>
                setDraft({ ...draft, availability: e.target.value as Draft["availability"] })
              }
              className={FIELD}
            >
              <option value="">Todas</option>
              <option value="IN_STOCK">Con stock</option>
              <option value="OUT_OF_STOCK">Sin stock</option>
            </select>
          </label>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="submit"
            className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-surface hover:bg-primary-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
          >
            Buscar
          </button>
          <button type="button" className={BTN} onClick={clearFilters}>
            Limpiar filtros
          </button>
        </div>
      </form>

      <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 rounded-md border border-primary/30 bg-surface p-2 text-sm">
        <p role="status" aria-live="polite" className="font-semibold text-text">
          <span className="text-text-muted">Grupo {groupLabel}: </span>
          {selectionCounterText(selection)}
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={BTN}
            aria-pressed={onlySelected}
            disabled={busy !== null || (!onlySelected && selectedIds.length === 0)}
            onClick={() => (onlySelected ? setOnlySelected(false) : void showOnlySelected())}
          >
            {onlySelected ? "Ver todos los resultados" : "Ver solo seleccionados"}
          </button>
          <button
            type="button"
            className={`${BTN} text-danger`}
            disabled={selectionIsEmpty(selection)}
            onClick={() => setConfirmClear(true)}
          >
            Limpiar selección
          </button>
        </div>
      </div>

      {!onlySelected && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <button
            type="button"
            className={BTN}
            disabled={pageRows.length === 0 || busy !== null}
            onClick={selectPage}
          >
            Seleccionar esta página ({counts.page})
          </button>
          <button
            type="button"
            className={BTN}
            disabled={pageRows.length === 0 || busy !== null}
            onClick={deselectPage}
          >
            Deseleccionar esta página
          </button>
          <button
            type="button"
            className={BTN}
            disabled={total === 0 || busy !== null}
            onClick={() => void selectAllFiltered()}
          >
            Seleccionar los {total} resultados filtrados
          </button>
          <span className="text-xs text-text-muted">
            «Esta página» marca solo lo que ves; «los {total} resultados» marca todo lo que cumple
            la búsqueda, en todas las páginas.
          </span>
        </div>
      )}

      <div aria-live="polite" className="min-h-5 text-sm">
        {busy && <p className="text-text-muted">{busy}</p>}
        {notice && <p className="text-success">{notice}</p>}
        {problem && (
          <p role="alert" className="text-danger">
            {problem}
          </p>
        )}
      </div>

      {catalog.isError && !onlySelected && (
        <p role="alert" className="text-sm text-danger">
          No pudimos cargar el catálogo.
        </p>
      )}
      {!onlySelected && catalog.isLoading && <p className="text-sm text-text-muted">Cargando…</p>}
      {!onlySelected && catalog.data && (
        <p className="text-sm text-text-muted">
          {catalog.data.total} {catalog.data.total === 1 ? "variante" : "variantes"} de{" "}
          {catalog.data.totalProducts} {catalog.data.totalProducts === 1 ? "producto" : "productos"}{" "}
          con esta búsqueda.
        </p>
      )}
      {pageRows.length === 0 && (onlySelected || catalog.data) && (
        <p className="rounded-md border border-dashed border-border p-6 text-center text-sm text-text-muted">
          {onlySelected
            ? "Todavía no marcaste ninguna variante."
            : "No encontramos anteojos con esta búsqueda."}
        </p>
      )}

      {pageRows.length > 0 && (
        <>
          <p className="text-xs text-text-muted">
            {everyPageRowSelected ? "Todas las variantes de esta página están marcadas." : ""}
          </p>
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {pageRows.map((row) => {
              const whole = !!selection.wholeProducts[row.productId];
              const checked = whole || !!selection.variants[row.variantId];
              const elsewhere = takenElsewhere[row.variantId];
              return (
                <li
                  key={row.variantId}
                  className={`flex gap-3 rounded-lg border p-3 ${checked ? "border-primary bg-primary/5" : "border-border"}`}
                >
                  {row.photoPublicIds[0] ? (
                    <button
                      type="button"
                      aria-haspopup="dialog"
                      aria-label={`Ver fotos de ${row.productName}, SKU ${row.sku}`}
                      title="Ver fotos"
                      onClick={(event) => {
                        event.stopPropagation();
                        viewTrigger.current = event.currentTarget;
                        setViewing({
                          row,
                          placeholder: event.currentTarget.querySelector("img")?.currentSrc || null,
                        });
                      }}
                      className="relative h-20 w-20 shrink-0 cursor-zoom-in rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    >
                      <ProductImage
                        publicId={row.photoPublicIds[0]}
                        alt=""
                        widths={CLOUDINARY_WIDTHS.adminThumbnail}
                        aspectRatio="1 / 1"
                        className="w-20 rounded-md"
                      />
                      <span
                        aria-hidden="true"
                        className="absolute bottom-1 right-1 inline-flex h-6 w-6 items-center justify-center rounded-full bg-surface/95 text-text shadow ring-1 ring-border"
                      >
                        <MagnifierIcon />
                      </span>
                    </button>
                  ) : (
                    <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded-md border border-dashed border-border bg-surface-muted p-1 text-center text-xs text-text-muted">
                      Sin foto
                    </div>
                  )}
                  <div className="min-w-0 flex-1 space-y-0.5 text-sm">
                    <p className="font-medium text-text">{row.productName}</p>
                    <p className="text-text-muted">
                      {row.brandName}
                      {row.modelCode ? ` · Modelo ${row.modelCode}` : ""}
                    </p>
                    <p className="text-text-muted">
                      SKU {row.sku} · {row.color ?? "Sin color"}
                    </p>
                    <p className="text-text">
                      {formatMoney(row.regularPrice)}{" "}
                      <span className={row.inStock ? "text-success" : "text-danger"}>
                        · {row.inStock ? "Con stock" : "Sin stock"}
                      </span>
                    </p>
                    {row.promotions.length > 0 && (
                      <p className="text-xs text-text-muted">
                        Ya en: {row.promotions.map((p) => p.name).join(", ")}
                      </p>
                    )}
                    {elsewhere && (
                      <p role="note" className="text-xs font-medium text-danger">
                        Ya está en el grupo {elsewhere}: no puede estar en dos grupos.
                      </p>
                    )}
                    <div className="flex flex-wrap items-center gap-3 pt-1">
                      <label className="flex items-center gap-2 text-text">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={whole}
                          onChange={() => toggleVariant(row)}
                          aria-label={`Seleccionar ${row.productName}, SKU ${row.sku}`}
                          className="h-5 w-5 accent-primary"
                        />
                        <span className="text-sm">
                          {whole ? "Producto completo" : "Seleccionar"}
                        </span>
                      </label>
                      <button
                        type="button"
                        aria-pressed={whole}
                        aria-label={`${whole ? "Quitar" : "Seleccionar"} todas las variantes de ${row.productName}`}
                        onClick={() => toggleWholeProduct(row)}
                        className="text-xs font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                      >
                        {whole ? "Quitar producto completo" : "Todas las variantes del producto"}
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}

      {totalPages > 1 && (
        <nav
          aria-label="Páginas de resultados"
          className="flex items-center justify-center gap-3 text-sm"
        >
          <button
            type="button"
            className={BTN}
            disabled={currentPage <= 1}
            onClick={() => (onlySelected ? setOnlyPage(currentPage - 1) : setPage(currentPage - 1))}
          >
            Anterior
          </button>
          <span>
            Página {currentPage} de {totalPages}
          </span>
          <button
            type="button"
            className={BTN}
            disabled={currentPage >= totalPages}
            onClick={() => (onlySelected ? setOnlyPage(currentPage + 1) : setPage(currentPage + 1))}
          >
            Siguiente
          </button>
        </nav>
      )}

      {viewing && (
        <ImageGalleryLightbox
          startIndex={0}
          closeOnBackdrop
          // Built only now, for this variant alone: no gallery is preloaded.
          photos={viewing.row.photoPublicIds.map((publicId, index) => ({
            src:
              buildCloudinaryZoomUrl(publicId) ??
              buildCloudinaryUrl(publicId, { width: 800 }) ??
              "",
            placeholderSrc: index === 0 ? viewing.placeholder : null,
            alt: `${viewing.row.productName}, ${rowCaption(viewing.row)}`,
            caption: rowCaption(viewing.row),
          }))}
          onClose={() => {
            setViewing(null);
            viewTrigger.current?.focus();
          }}
        />
      )}

      {confirmClear && (
        <ConfirmDialog
          title="Limpiar la selección"
          tone="danger"
          confirmLabel="Sí, limpiar"
          onCancel={() => setConfirmClear(false)}
          onConfirm={() => {
            update((next) => {
              next.variants = {};
              next.wholeProducts = {};
            });
            setConfirmClear(false);
            setNotice(`Se limpió la selección del grupo ${groupLabel}.`);
          }}
        >
          <p>
            Se van a desmarcar todos los anteojos del grupo {groupLabel}. Los filtros no cambian.
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}
