import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import type {
  AdminVariantDto,
  RemoveOneUnitResponse,
  StockConflictDetails,
} from "@soluciones-opticas/shared";
import { ApiClientError } from "../../services/api-client";
import { useRemoveOneUnitMutation, useUpdateVariantMutation } from "../../services/queries/admin";
import { ProductImage } from "../../components/products/ProductImage";
import { CLOUDINARY_WIDTHS } from "../../lib/cloudinary";

// Stock of one variant (docs/INVENTARIO.md). The number edited here is the
// AVAILABLE stock — units that can still be sold. Units reserved by pending
// online orders and units sold but not delivered yet are shown next to it,
// never mixed into it.
//
// «Guardar stock» saves over the version this card showed: if the stock
// changed meanwhile (an online order, an expiry, another admin tab) the API
// answers 409 and nothing is saved; the card then shows the current figure
// and lets the admin decide. «Dar de baja 1 unidad» is a separate, atomic
// operation with its own confirmation and a key that makes a double click
// or a retry remove one unit only.

const isBlank = (value: string) => value.trim() === "";

const ORDER_STATUS_LABEL: Record<string, string> = {
  PENDING_PAYMENT: "Esperando pago",
  PAID: "Pagado, sin entregar",
  PAID_NEEDS_REVIEW: "Pagado, requiere revisión",
};

function isStockConflict(
  error: unknown,
): error is ApiClientError & { details: StockConflictDetails } {
  return (
    error instanceof ApiClientError &&
    error.code === "STOCK_VERSION_CONFLICT" &&
    typeof (error.details as StockConflictDetails | undefined)?.currentStock === "number"
  );
}

export function VariantStockPanel({
  productId,
  variant,
  title,
}: {
  productId: string;
  variant: AdminVariantDto;
  /** How the variant is named to the admin (color, presentation…). */
  title: string;
}) {
  const updateVariant = useUpdateVariantMutation(productId);
  const [stock, setStock] = useState(variant.stock.toString());
  // The figure (and its version) the admin based the edit on. Updated only
  // when the admin has seen a newer one: after their own save, or when a
  // conflict was shown to them.
  const [seen, setSeen] = useState({ stock: variant.stock, version: variant.stockVersion });
  const [conflict, setConflict] = useState<{ current: number; typed: number } | null>(null);
  const [saved, setSaved] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const inventory = variant.inventory;

  // A stock the admin did not type (a removal, a refetch after an order)
  // is shown at once when the field still holds the previous figure.
  const lastShown = useRef(variant.stock);
  useEffect(() => {
    if (variant.stock === lastShown.current) return;
    setStock((typed) =>
      typed === lastShown.current.toString() ? variant.stock.toString() : typed,
    );
    lastShown.current = variant.stock;
  }, [variant.stock]);

  function save() {
    const typed = Number(stock);
    setSaved(false);
    updateVariant.mutate(
      { variantId: variant.id, body: { stock: typed, expectedStockVersion: seen.version } },
      {
        onSuccess: (updated) => {
          setSeen({ stock: updated.stock, version: updated.stockVersion });
          setConflict(null);
          setSaved(true);
          lastShown.current = updated.stock;
        },
        onError: (error) => {
          if (isStockConflict(error)) {
            setConflict({ current: error.details.currentStock, typed });
            setSeen({
              stock: error.details.currentStock,
              version: error.details.currentStockVersion,
            });
          }
        },
      },
    );
  }

  const updateError =
    updateVariant.error instanceof ApiClientError && !isStockConflict(updateVariant.error)
      ? updateVariant.error.message
      : undefined;

  return (
    <div className="mt-3 rounded-md bg-surface-muted/60 p-3">
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col text-xs font-medium text-text-muted">
          Disponibles para vender
          <input
            type="number"
            min="0"
            step="1"
            value={stock}
            onChange={(e) => {
              setStock(e.target.value);
              setSaved(false);
            }}
            aria-label={`Stock de ${variant.sku}`}
            aria-invalid={isBlank(stock)}
            aria-describedby={isBlank(stock) ? `stock-hint-${variant.id}` : undefined}
            className="mt-1 w-24 rounded-md border border-border bg-surface px-2 py-1.5 text-sm text-text"
          />
        </label>
        <button
          type="button"
          onClick={save}
          disabled={updateVariant.isPending || isBlank(stock) || Number(stock) === seen.stock}
          className="rounded-md border border-border px-3 py-1.5 text-sm font-medium text-text hover:bg-surface disabled:opacity-60"
        >
          {updateVariant.isPending ? "Guardando…" : "Guardar stock"}
        </button>
        <button
          type="button"
          onClick={() => setConfirming(true)}
          disabled={variant.stock < 1 || confirming}
          className="rounded-md border border-border px-3 py-1.5 text-sm font-medium text-text hover:bg-surface disabled:opacity-60"
        >
          Dar de baja 1 unidad
        </button>
      </div>

      {inventory && (
        <p className="mt-2 text-xs text-text-muted" aria-label={`Inventario de ${variant.sku}`}>
          Físicas en el local: <strong className="text-text">{inventory.physical}</strong> ·
          Disponibles: <strong className="text-text">{inventory.available}</strong> · Reservadas
          (esperando pago): <strong className="text-text">{inventory.reserved}</strong> · Vendidas
          sin entregar: <strong className="text-text">{inventory.soldAwaitingDelivery}</strong>
        </p>
      )}
      {inventory && inventory.orders.length > 0 && (
        <ul className="mt-1 space-y-0.5 text-xs text-text-muted">
          {inventory.orders.map((order) => (
            <li key={order.orderNumber}>
              <Link
                to={`/admin/orders/${encodeURIComponent(order.orderNumber)}`}
                className="font-medium text-primary hover:underline"
              >
                {order.orderNumber}
              </Link>{" "}
              · {order.quantity} u. · {ORDER_STATUS_LABEL[order.status] ?? order.status}
            </li>
          ))}
        </ul>
      )}

      {isBlank(stock) && (
        <p id={`stock-hint-${variant.id}`} className="mt-1 text-xs text-danger">
          Ingresá el stock (0 si no hay unidades).
        </p>
      )}
      <div role="status" className="text-xs text-success">
        {saved && !conflict && "Stock guardado."}
      </div>
      {conflict && (
        <div
          role="alert"
          className="mt-2 rounded-md border border-primary/40 bg-primary/5 p-2 text-xs text-text"
        >
          <p>
            El stock cambió mientras tenías la ficha abierta (por una compra online, una reserva
            vencida u otra pestaña). <strong>Ahora hay {conflict.current} disponible(s).</strong> Tu
            número ({conflict.typed}) <strong>no se guardó</strong>.
          </p>
          <div className="mt-1 flex flex-wrap gap-2">
            <button
              type="button"
              className="font-medium text-primary hover:underline"
              onClick={() => {
                setStock(conflict.current.toString());
                setConflict(null);
              }}
            >
              Usar el actual ({conflict.current})
            </button>
            <span>o revisá tu número y tocá «Guardar stock» de nuevo.</span>
          </div>
        </div>
      )}
      {updateError && (
        <p role="alert" className="mt-1 text-xs text-danger">
          No pudimos guardar el stock: {updateError}
        </p>
      )}

      {confirming && (
        <RemoveOneUnitDialog
          productId={productId}
          variant={variant}
          title={title}
          onClose={() => setConfirming(false)}
          onRemoved={(result) => {
            setSeen({ stock: result.variant.stock, version: result.variant.stockVersion });
            setConflict(null);
          }}
        />
      )}
    </div>
  );
}

function RemoveOneUnitDialog({
  productId,
  variant,
  title,
  onClose,
  onRemoved,
}: {
  productId: string;
  variant: AdminVariantDto;
  title: string;
  onClose: () => void;
  onRemoved: (result: RemoveOneUnitResponse) => void;
}) {
  const remove = useRemoveOneUnitMutation(productId);
  // One key per confirmed removal, kept for retries of THIS removal: a
  // double click or a lost answer never removes a second unit.
  const operationKey = useRef(crypto.randomUUID());
  const [note, setNote] = useState("");
  const [done, setDone] = useState<RemoveOneUnitResponse | null>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const photo = variant.images[0];

  useEffect(() => {
    confirmRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !remove.isPending) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, remove.isPending]);

  const error = remove.error instanceof ApiClientError ? remove.error.message : undefined;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center"
      onClick={(event) => {
        if (event.target === event.currentTarget && !remove.isPending) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={`remove-title-${variant.id}`}
        className="w-full max-w-sm rounded-lg bg-surface p-4 shadow-xl"
      >
        <h3 id={`remove-title-${variant.id}`} className="text-base font-semibold text-text">
          {done ? "Unidad dada de baja" : "¿Dar de baja 1 unidad?"}
        </h3>
        <div className="mt-3 flex items-center gap-3">
          {photo ? (
            <ProductImage
              publicId={photo.cloudinaryPublicId}
              alt={`Foto de ${title}, SKU ${variant.sku}`}
              widths={CLOUDINARY_WIDTHS.adminThumbnail}
              aspectRatio="1 / 1"
              fit="contain"
              className="w-20 shrink-0 rounded-md border border-border bg-white"
            />
          ) : (
            <div className="flex h-20 w-20 shrink-0 items-center justify-center rounded-md border border-dashed border-border text-xs text-text-muted">
              Sin fotos
            </div>
          )}
          <div className="min-w-0 text-sm">
            <p className="font-medium text-text">{title}</p>
            <p className="text-text-muted">SKU {variant.sku}</p>
            <p className="text-text">
              {done
                ? `Quedaban ${done.movement.stockBefore} → quedan ${done.movement.stockAfter} disponibles.`
                : `Disponibles: ${variant.stock} → ${variant.stock - 1}`}
            </p>
          </div>
        </div>
        {!done && (
          <>
            <label className="mt-3 block text-xs font-medium text-text-muted">
              Motivo (opcional)
              <input
                value={note}
                onChange={(e) => setNote(e.target.value)}
                maxLength={200}
                placeholder="Venta en el local, pieza dañada…"
                className="mt-1 w-full rounded-md border border-border bg-surface-muted px-2 py-1.5 text-sm text-text"
              />
            </label>
            <p className="mt-2 text-xs text-text-muted">
              Solo se descuentan unidades disponibles: las reservadas por pedidos online no se
              tocan.
            </p>
          </>
        )}
        {error && (
          <p role="alert" className="mt-2 text-sm text-danger">
            {error}
          </p>
        )}
        <div className="mt-4 flex justify-end gap-2">
          {done ? (
            <button
              type="button"
              onClick={onClose}
              className="rounded-md bg-primary px-3 py-1.5 text-sm font-semibold text-surface hover:bg-primary-dark"
            >
              Listo
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={onClose}
                disabled={remove.isPending}
                className="rounded-md border border-border px-3 py-1.5 text-sm font-medium text-text disabled:opacity-60"
              >
                Cancelar
              </button>
              <button
                ref={confirmRef}
                type="button"
                disabled={remove.isPending}
                onClick={() =>
                  remove.mutate(
                    {
                      variantId: variant.id,
                      body: { operationKey: operationKey.current, note: note.trim() || null },
                    },
                    {
                      onSuccess: (result) => {
                        setDone(result);
                        onRemoved(result);
                      },
                    },
                  )
                }
                className="rounded-md bg-danger px-3 py-1.5 text-sm font-semibold text-surface disabled:opacity-60"
              >
                {remove.isPending ? "Dando de baja…" : "Confirmar baja"}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
