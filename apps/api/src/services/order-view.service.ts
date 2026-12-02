import type { Prisma } from "@prisma/client";
import type {
  AccountOrderSummaryDto,
  CheckoutOrderResponse,
  OrderPaymentStatus,
  PublicOrderDto,
} from "@soluciones-opticas/shared";
import { prisma } from "../lib/prisma.js";
import { IMAGE_ORDER } from "../lib/image-order.js";
import { PROCESSING_PROVIDER_STATUSES } from "../lib/order-policy.js";
import { ApiError } from "../lib/api-error.js";
import { visibleFulfillmentStage } from "../lib/order-fulfillment.js";
import {
  ITEM_BENEFIT_SELECT,
  ORDER_PROMOTIONS_SELECT,
  itemBenefitFields,
  toOrderBenefitDtos,
} from "./pricing.service.js";
import {
  expireOrderReservation,
  findOrderIdForAccessToken,
  type CreatedOrder,
} from "./order.service.js";

// The buyer's view of an order (ADR-0025, docs/PAYMENTS.md). Every field
// that leaves the API is chosen here, in an explicit select + mapper —
// never a serialized Prisma row. Deliberately absent: the access token
// hash, the carrier cost and the absorbed cost (internal business data),
// the shipping quote log, payment ids/keys and PaymentEvent.

const PUBLIC_ORDER_SELECT = {
  id: true,
  orderNumber: true,
  status: true,
  createdAt: true,
  stockReservedUntil: true,
  fulfilledAt: true,
  fulfillmentStage: true,
  customerFirstName: true,
  customerLastName: true,
  customerEmail: true,
  customerPhone: true,
  deliveryMethod: true,
  deliveryRecipient: true,
  deliveryStreetName: true,
  deliveryStreetNumber: true,
  deliveryFloor: true,
  deliveryApartment: true,
  deliveryCity: true,
  deliveryProvinceCode: true,
  deliveryPostalCode: true,
  deliveryReferences: true,
  pickupBranchName: true,
  pickupAddress: true,
  invoiceRequested: true,
  billingName: true,
  billingTaxId: true,
  billingAddressLine: true,
  requiresOpticalConsultation: true,
  currency: true,
  itemsSubtotal: true,
  customerShippingPrice: true,
  grandTotal: true,
  discountTotal: true,
  paymentMethod: true,
  promotions: ORDER_PROMOTIONS_SELECT,
  items: {
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      productName: true,
      productSlug: true,
      variantSku: true,
      variantColor: true,
      variantMaterial: true,
      lensTypeName: true,
      lensOptionName: true,
      lensTreatments: true,
      graduationMode: true,
      requiresOpticalConsultation: true,
      framePrice: true,
      lensPrice: true,
      unitPrice: true,
      quantity: true,
      lineTotal: true,
      ...ITEM_BENEFIT_SELECT,
      // The variant's main photo today (null if it has none or was
      // deleted): the same public_id the catalog already serves.
      variant: {
        select: {
          images: { orderBy: IMAGE_ORDER, take: 1, select: { cloudinaryPublicId: true } },
        },
      },
    },
  },
  payments: { orderBy: { createdAt: "desc" }, select: { status: true, providerStatus: true } },
} satisfies Prisma.OrderSelect;

type PublicOrderRow = Prisma.OrderGetPayload<{ select: typeof PUBLIC_ORDER_SELECT }>;

/** Latest payment attempt's status, or NOT_STARTED when there is none —
 * a DTO value only; no Payment row is ever created to represent it. */
function paymentStatusOf(payments: { status: OrderPaymentStatus }[]): OrderPaymentStatus {
  // Money that moved outranks a newer attempt that did not: an order paid
  // by its first attempt is never shown as "cancelled" because a second
  // checkout was opened and abandoned. Newest first within each rank.
  for (const settled of ["CHARGED_BACK", "REFUNDED", "APPROVED"] as const) {
    if (payments.some((p) => p.status === settled)) return settled;
  }
  return payments[0]?.status ?? "NOT_STARTED";
}

export function toPublicOrderDto(row: PublicOrderRow): PublicOrderDto {
  return {
    orderNumber: row.orderNumber,
    status: row.status,
    paymentStatus: paymentStatusOf(row.payments),
    createdAt: row.createdAt.toISOString(),
    stockReservedUntil:
      row.status === "PENDING_PAYMENT" && row.stockReservedUntil
        ? row.stockReservedUntil.toISOString()
        : null,
    customer: {
      firstName: row.customerFirstName,
      lastName: row.customerLastName,
      email: row.customerEmail,
      phone: row.customerPhone,
    },
    delivery:
      row.deliveryMethod === "PICKUP"
        ? { method: "PICKUP", branchName: row.pickupBranchName, address: row.pickupAddress }
        : {
            method: "DELIVERY",
            address: {
              recipientName: row.deliveryRecipient,
              streetName: row.deliveryStreetName,
              streetNumber: row.deliveryStreetNumber,
              floor: row.deliveryFloor,
              apartment: row.deliveryApartment,
              city: row.deliveryCity,
              provinceCode: row.deliveryProvinceCode,
              postalCode: row.deliveryPostalCode,
              references: row.deliveryReferences,
            },
          },
    billing: {
      invoiceRequested: row.invoiceRequested,
      billingName: row.billingName,
      billingTaxId: row.billingTaxId,
      billingAddressLine: row.billingAddressLine,
    },
    requiresOpticalConsultation: row.requiresOpticalConsultation,
    items: row.items.map((item) => ({
      productName: item.productName,
      productSlug: item.productSlug,
      variantSku: item.variantSku,
      variantColor: item.variantColor,
      variantMaterial: item.variantMaterial,
      lens: item.lensTypeName
        ? {
            typeName: item.lensTypeName,
            optionName: item.lensOptionName,
            treatments: item.lensTreatments,
          }
        : null,
      graduationMode: item.graduationMode,
      requiresOpticalConsultation: item.requiresOpticalConsultation,
      framePrice: item.framePrice.toNumber(),
      lensPrice: item.lensPrice.toNumber(),
      unitPrice: item.unitPrice.toNumber(),
      quantity: item.quantity,
      lineTotal: item.lineTotal.toNumber(),
      ...itemBenefitFields(item, "PUBLIC"),
      photoPublicId: item.variant?.images[0]?.cloudinaryPublicId ?? null,
    })),
    fulfilledAt: row.fulfilledAt?.toISOString() ?? null,
    // Shown only while PAID (or delivered); never an actor or a history.
    fulfillmentStage: visibleFulfillmentStage(row),
    // Mercado Pago reports an open attempt as being processed: the page
    // must not offer another payment or a cancellation meanwhile.
    paymentInProgress: row.payments.some(
      (p) =>
        p.status === "PENDING" &&
        (PROCESSING_PROVIDER_STATUSES as readonly string[]).includes(p.providerStatus ?? ""),
    ),
    currency: row.currency,
    itemsSubtotal: row.itemsSubtotal.toNumber(),
    customerShippingPrice: row.customerShippingPrice.toNumber(),
    grandTotal: row.grandTotal.toNumber(),
    discountTotal: row.discountTotal.toNumber(),
    paymentMethod: row.paymentMethod,
    benefits: toOrderBenefitDtos(row.promotions, "PUBLIC"),
  };
}

/** Response of POST /api/checkout/orders. The raw access token is only
 * included for a guest: an account reaches its orders through its
 * session instead. */
export function toCheckoutOrderResponse(
  order: CreatedOrder,
  options: { includeAccessToken: boolean },
): CheckoutOrderResponse {
  return {
    orderNumber: order.orderNumber,
    ...(options.includeAccessToken ? { accessToken: order.accessToken } : {}),
    status: order.status,
    paymentStatus: "NOT_STARTED",
    currency: order.currency,
    itemsSubtotal: order.itemsSubtotal.toNumber(),
    customerShippingPrice: order.customerShippingPrice.toNumber(),
    grandTotal: order.grandTotal.toNumber(),
    discountTotal: order.discountTotal.toNumber(),
    paymentMethod: order.paymentMethod,
    requiresOpticalConsultation: order.requiresOpticalConsultation,
    stockReservedUntil: order.stockReservedUntil.toISOString(),
  };
}

/** A pending order whose reservation already ran out is expired on read,
 * so the buyer never sees a stale PENDING_PAYMENT (idempotent). */
async function loadPublicOrder(where: Prisma.OrderWhereInput): Promise<PublicOrderRow | null> {
  const row = await prisma.order.findFirst({ where, select: PUBLIC_ORDER_SELECT });
  if (
    row?.status === "PENDING_PAYMENT" &&
    row.stockReservedUntil &&
    row.stockReservedUntil < new Date()
  ) {
    // Whether this call or a concurrent sweep claimed the expiry (or it
    // was refused because a payment is being processed), the row read
    // above is stale: read it again either way.
    await expireOrderReservation(row.id);
    return prisma.order.findFirst({ where: { id: row.id }, select: PUBLIC_ORDER_SELECT });
  }
  return row;
}

export const ORDER_NOT_FOUND_MESSAGE = "No encontramos un pedido con esos datos.";

/** Who may act on an order (view it, start its payment): a guest with
 * the order's access token, or the account that owns it. The token check
 * is the Phase B one (findOrderIdForAccessToken, constant-time); every
 * failure is the same 404. */
export async function resolveOrderAccess(access: {
  orderNumber: string;
  accessToken: string | null;
  userId: string | null;
}): Promise<string> {
  const orderId = access.accessToken
    ? await findOrderIdForAccessToken(access.orderNumber, access.accessToken)
    : access.userId
      ? ((
          await prisma.order.findFirst({
            where: { orderNumber: access.orderNumber, userId: access.userId },
            select: { id: true },
          })
        )?.id ?? null)
      : null;
  if (!orderId) throw ApiError.notFound(ORDER_NOT_FOUND_MESSAGE);
  return orderId;
}

/** Guest access: order number + the token from X-Order-Access-Token.
 * Unknown order and wrong token give the same 404. */
export async function getGuestOrder(
  orderNumber: string,
  rawToken: string,
): Promise<PublicOrderDto> {
  const orderId = await findOrderIdForAccessToken(orderNumber, rawToken);
  const row = orderId ? await loadPublicOrder({ id: orderId }) : null;
  if (!row) throw ApiError.notFound(ORDER_NOT_FOUND_MESSAGE);
  return toPublicOrderDto(row);
}

/** Only the caller's own orders; another account's order number is the
 * same 404 as a nonexistent one. */
export async function getAccountOrder(
  userId: string,
  orderNumber: string,
): Promise<PublicOrderDto> {
  const row = await loadPublicOrder({ orderNumber, userId });
  if (!row) throw ApiError.notFound(ORDER_NOT_FOUND_MESSAGE);
  return toPublicOrderDto(row);
}

/** Most recent first, capped: the account page shows recent purchases,
 * not an unbounded ledger (pagination when real volume needs it). */
export const ACCOUNT_ORDERS_LIMIT = 50;

export async function listAccountOrders(userId: string): Promise<AccountOrderSummaryDto[]> {
  const now = new Date();
  const due = await prisma.order.findMany({
    where: { userId, status: "PENDING_PAYMENT", stockReservedUntil: { lt: now } },
    select: { id: true },
  });
  for (const { id } of due) await expireOrderReservation(id, now);

  const rows = await prisma.order.findMany({
    where: { userId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: ACCOUNT_ORDERS_LIMIT,
    select: {
      orderNumber: true,
      status: true,
      createdAt: true,
      deliveryMethod: true,
      currency: true,
      grandTotal: true,
      items: { select: { quantity: true } },
      payments: { orderBy: { createdAt: "desc" }, select: { status: true } },
    },
  });
  return rows.map((row) => ({
    orderNumber: row.orderNumber,
    status: row.status,
    paymentStatus: paymentStatusOf(row.payments),
    createdAt: row.createdAt.toISOString(),
    deliveryMethod: row.deliveryMethod,
    itemCount: row.items.reduce((sum, item) => sum + item.quantity, 0),
    currency: row.currency,
    grandTotal: row.grandTotal.toNumber(),
  }));
}
