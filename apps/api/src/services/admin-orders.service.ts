import type { Prisma } from "@prisma/client";
import type {
  AdminOnlineOrderDto,
  AdminOrderHistoryEntryDto,
  AdminOrderDetailDto,
  AdminOrderView,
  OrderReservationStatus,
} from "@soluciones-opticas/shared";
import { prisma } from "../lib/prisma.js";
import { ApiError } from "../lib/api-error.js";
import { IMAGE_ORDER } from "../lib/image-order.js";
import { env } from "../lib/env.js";
import { fulfillmentDtoOf, paymentStateOf, stageMovable } from "../lib/order-fulfillment.js";
import { hasMoneyMovingPayment } from "../lib/order-policy.js";
import * as orderService from "./order.service.js";
import {
  ORDER_PROMOTIONS_SELECT,
  itemBenefitFields,
  toOrderBenefitDtos,
} from "./pricing.service.js";

// Online orders for the admin (ADR-0036, docs/PEDIDOS_Y_PAGOS.md). Order,
// payment, reservation, invoice and email each keep their own state, so a
// problem in one never hides behind another. Contact data shown is what the
// buyer gave for that order. There is no "mark as paid" here: a Mercado
// Pago payment is approved only by the verified webhook.

type ReservationFields = {
  status: string;
  stockReleasedAt: Date | null;
  fulfilledAt: Date | null;
  stockReturnedAt: Date | null;
};

export function reservationStatusOf(order: ReservationFields): OrderReservationStatus {
  if (order.stockReturnedAt) return "RETURNED";
  if (order.fulfilledAt) return "DELIVERED";
  if (order.stockReleasedAt) return "RELEASED";
  if (order.status === "PENDING_PAYMENT") return "HELD";
  if (order.status === "PAID" || order.status === "PAID_NEEDS_REVIEW") return "SOLD";
  return "RELEASED";
}

const VIEW_STATUS: Record<Exclude<AdminOrderView, "ALL">, Prisma.OrderWhereInput> = {
  PENDING: { status: "PENDING_PAYMENT" },
  PAID: { status: "PAID" },
  REVIEW: { status: "PAID_NEEDS_REVIEW" },
  CANCELLED: { status: "CANCELLED" },
  EXPIRED: { status: "EXPIRED" },
};

export interface AdminOrdersQuery {
  page: number;
  limit: number;
  view?: AdminOrderView;
  /** Order number, whole or part (e.g. "42" or "SOJ-000042"). */
  q?: string;
  /** Inclusive day range, YYYY-MM-DD, Argentina time (UTC−3). */
  from?: string;
  to?: string;
}

const AR_OFFSET = "-03:00";

function whereFor(query: AdminOrdersQuery): Prisma.OrderWhereInput {
  const and: Prisma.OrderWhereInput[] = [];
  if (query.view && query.view !== "ALL") and.push(VIEW_STATUS[query.view]);
  const q = query.q?.trim().toUpperCase();
  if (q) and.push({ orderNumber: { contains: q } });
  if (query.from) and.push({ createdAt: { gte: new Date(`${query.from}T00:00:00${AR_OFFSET}`) } });
  if (query.to) {
    const end = new Date(`${query.to}T00:00:00${AR_OFFSET}`);
    end.setUTCDate(end.getUTCDate() + 1);
    and.push({ createdAt: { lt: end } });
  }
  return and.length > 0 ? { AND: and } : {};
}

export async function listOnlineOrders(query: AdminOrdersQuery) {
  const { page, limit } = query;
  const where = whereFor(query);
  const [total, orders, counts] = await Promise.all([
    prisma.order.count({ where }),
    prisma.order.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
      include: {
        payments: { orderBy: { createdAt: "desc" } },
        items: { select: { quantity: true } },
      },
    }),
    prisma.order.groupBy({ by: ["status"], _count: { _all: true } }),
  ]);
  const requests = await prisma.onlineInvoiceRequest.findMany({
    where: { orderId: { in: orders.map((order) => order.id) } },
    include: { sale: { include: { document: { include: { email: true } } } } },
  });
  const byOrder = new Map(requests.map((request) => [request.orderId, request]));
  const data: AdminOnlineOrderDto[] = orders.map((order) => {
    // The attempt that moved money first, else the newest one. (`payment` is
    // the legacy summary; `paymentState` below is the one to show.)
    const payment =
      order.payments.find((p) => ["CHARGED_BACK", "REFUNDED", "APPROVED"].includes(p.status)) ??
      order.payments[0] ??
      null;
    const request = byOrder.get(order.id) ?? null;
    const document = request?.sale?.document ?? null;
    return {
      orderNumber: order.orderNumber,
      createdAt: order.createdAt.toISOString(),
      buyerName: `${order.customerFirstName} ${order.customerLastName}`.trim(),
      buyerEmail: order.customerEmail,
      grandTotal: order.grandTotal.toNumber(),
      orderStatus: order.status,
      payment: payment
        ? { status: payment.status, failureCode: payment.failureCode, provider: payment.provider }
        : null,
      paymentState: paymentStateOf(order, order.payments),
      fulfillment: fulfillmentDtoOf(order),
      invoice: request
        ? {
            requestStatus: request.status,
            blockerReason: request.blockerReason,
            documentId: document?.id ?? null,
            documentStatus: document?.status ?? null,
          }
        : null,
      emailStatus: document?.email?.status ?? null,
      reservationStatus: reservationStatusOf(order),
      reviewReason: order.status === "PAID_NEEDS_REVIEW" ? order.reviewReason : null,
      deliveryMethod: order.deliveryMethod,
      itemCount: order.items.reduce((sum, item) => sum + item.quantity, 0),
    };
  });
  const byStatus = Object.fromEntries(counts.map((c) => [c.status, c._count._all]));
  return {
    data,
    counts: {
      PENDING: byStatus.PENDING_PAYMENT ?? 0,
      PAID: byStatus.PAID ?? 0,
      REVIEW: byStatus.PAID_NEEDS_REVIEW ?? 0,
      CANCELLED: byStatus.CANCELLED ?? 0,
      EXPIRED: byStatus.EXPIRED ?? 0,
    },
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  };
}

async function requireOrderId(orderNumber: string): Promise<string> {
  const order = await prisma.order.findUnique({ where: { orderNumber }, select: { id: true } });
  if (!order) throw ApiError.notFound("No encontramos ese pedido.");
  return order.id;
}

export async function getOrderDetail(orderNumber: string): Promise<AdminOrderDetailDto> {
  const order = await prisma.order.findUnique({
    where: { orderNumber },
    include: {
      payments: { orderBy: { createdAt: "desc" } },
      promotions: ORDER_PROMOTIONS_SELECT,
      adminEvents: {
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        include: { actor: { select: { firstName: true, lastName: true, email: true } } },
      },
      items: {
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        include: {
          orderPromotion: { select: { publicLabel: true, name: true, kind: true } },
          variant: {
            select: {
              images: { orderBy: IMAGE_ORDER, take: 1, select: { cloudinaryPublicId: true } },
            },
          },
        },
      },
    },
  });
  if (!order) throw ApiError.notFound("No encontramos ese pedido.");

  const holds = order.stockReleasedAt === null && order.fulfilledAt === null;
  const movable = stageMovable(order);
  const moneyReturned = order.reviewReason === "REFUNDED" || order.reviewReason === "CHARGED_BACK";
  return {
    orderNumber: order.orderNumber,
    createdAt: order.createdAt.toISOString(),
    status: order.status,
    reservationStatus: reservationStatusOf(order),
    stockReservedUntil:
      order.status === "PENDING_PAYMENT" ? (order.stockReservedUntil?.toISOString() ?? null) : null,
    paidAt: order.paidAt?.toISOString() ?? null,
    cancelledAt: order.cancelledAt?.toISOString() ?? null,
    cancelReason: order.cancelReason,
    fulfilledAt: order.fulfilledAt?.toISOString() ?? null,
    stockReturnedAt: order.stockReturnedAt?.toISOString() ?? null,
    reviewReason: order.reviewReason,
    reviewResolvedAt: order.reviewResolvedAt?.toISOString() ?? null,
    customer: {
      firstName: order.customerFirstName,
      lastName: order.customerLastName,
      email: order.customerEmail,
      phone: order.customerPhone,
    },
    delivery:
      order.deliveryMethod === "PICKUP"
        ? { method: "PICKUP", branchName: order.pickupBranchName, address: order.pickupAddress }
        : {
            method: "DELIVERY",
            recipient: order.deliveryRecipient,
            address: [
              order.deliveryStreetName,
              order.deliveryStreetNumber,
              order.deliveryFloor && `piso ${order.deliveryFloor}`,
              order.deliveryApartment && `depto. ${order.deliveryApartment}`,
            ]
              .filter(Boolean)
              .join(" "),
            city: order.deliveryCity,
            provinceCode: order.deliveryProvinceCode,
            postalCode: order.deliveryPostalCode,
            references: order.deliveryReferences,
          },
    items: order.items.map((item) => ({
      productName: item.productName,
      productSlug: item.productSlug,
      productKind: item.productKind,
      variantId: item.variantId,
      variantSku: item.variantSku,
      variantColor: item.variantColor,
      variantMaterial: item.variantMaterial,
      photoPublicId: item.variant?.images[0]?.cloudinaryPublicId ?? null,
      lensTypeName: item.lensTypeName,
      lensOptionName: item.lensOptionName,
      graduationMode: item.graduationMode,
      quantity: item.quantity,
      unitPrice: item.unitPrice.toNumber(),
      lineTotal: item.lineTotal.toNumber(),
      ...itemBenefitFields(item, "ADMIN"),
    })),
    currency: order.currency,
    itemsSubtotal: order.itemsSubtotal.toNumber(),
    customerShippingPrice: order.customerShippingPrice.toNumber(),
    grandTotal: order.grandTotal.toNumber(),
    discountTotal: order.discountTotal.toNumber(),
    paymentMethod: order.paymentMethod,
    benefits: toOrderBenefitDtos(order.promotions, "ADMIN"),
    pricingRules: order.pricingRules,
    payments: order.payments.map((p) => ({
      provider: p.provider,
      status: p.status,
      providerOrderId: p.providerOrderId,
      providerPaymentId: p.providerPaymentId,
      providerStatus: p.providerStatus,
      providerStatusDetail: p.providerStatusDetail,
      amount: p.amount.toNumber(),
      currency: p.currency,
      method: p.method,
      approvedAt: p.approvedAt?.toISOString() ?? null,
      failureCode: p.failureCode,
      createdAt: p.createdAt.toISOString(),
    })),
    paymentState: paymentStateOf(order, order.payments),
    fulfillment: fulfillmentDtoOf(order),
    history: order.adminEvents.map((event) => ({
      kind: event.kind as AdminOrderHistoryEntryDto["kind"],
      at: event.createdAt.toISOString(),
      actor: event.actor
        ? {
            name: `${event.actor.firstName} ${event.actor.lastName}`.trim(),
            email: event.actor.email,
          }
        : null,
    })),
    actions: {
      // «Registrar acreditación» (simulated while BANK_TRANSFER_MODE=demo).
      // An expired or cancelled order is allowed on purpose: the money
      // arrived, and the late-payment policy decides (D-4).
      confirmTransfer:
        env.BANK_TRANSFER_MODE === "demo" &&
        order.paymentMethod === "BANK_TRANSFER" &&
        ["PENDING_PAYMENT", "EXPIRED", "CANCELLED"].includes(order.status) &&
        // Also offered again when a late confirmation was recorded but the
        // order never left EXPIRED/CANCELLED: retrying finishes the job.
        (!order.payments.some((p) => p.provider === "BANK_TRANSFER") ||
          (order.status !== "PENDING_PAYMENT" &&
            order.payments.some((p) => p.provider === "BANK_TRANSFER" && p.status === "APPROVED"))),
      // Same rule cancelPendingOrder enforces: never offered while a payment
      // is approved or in process (it would answer 409 PAYMENT_IN_PROGRESS).
      cancel: order.status === "PENDING_PAYMENT" && !hasMoneyMovingPayment(order.payments),
      fulfill: order.status === "PAID" && holds,
      resolveReview: order.status === "PAID_NEEDS_REVIEW",
      keepAllowed: order.status === "PAID_NEEDS_REVIEW" && !moneyReturned,
      registerReturn: order.fulfilledAt !== null && order.stockReturnedAt === null,
      markPreparing: movable && order.fulfillmentStage === "NOT_STARTED",
      markReady: movable && ["NOT_STARTED", "PREPARING"].includes(order.fulfillmentStage),
    },
  };
}

// ---------------------------------------------------------------------------
// Actions — every one re-checks its state transition atomically in
// order.service.ts; the `actions` flags above are only a hint for the UI.

export async function cancelOrder(orderNumber: string, actorUserId: string | null = null) {
  await orderService.cancelPendingOrder(
    await requireOrderId(orderNumber),
    "ADMIN",
    new Date(),
    actorUserId,
  );
  return getOrderDetail(orderNumber);
}

export async function fulfillOrder(orderNumber: string, actorUserId: string | null = null) {
  await orderService.markOrderFulfilled(await requireOrderId(orderNumber), new Date(), actorUserId);
  return getOrderDetail(orderNumber);
}

export async function advanceStage(
  orderNumber: string,
  stage: "PREPARING" | "READY",
  actorUserId: string | null,
) {
  await orderService.advanceFulfillmentStage(await requireOrderId(orderNumber), stage, actorUserId);
  return getOrderDetail(orderNumber);
}

export async function resolveReview(
  orderNumber: string,
  resolution: "KEEP" | "CLOSE",
  actorUserId: string | null = null,
) {
  await orderService.resolveOrderReview(
    await requireOrderId(orderNumber),
    resolution,
    new Date(),
    actorUserId,
  );
  return getOrderDetail(orderNumber);
}

export async function registerReturn(orderNumber: string, actorUserId: string | null) {
  await orderService.registerOrderReturn(await requireOrderId(orderNumber), actorUserId);
  return getOrderDetail(orderNumber);
}

export async function confirmTransfer(
  orderNumber: string,
  reference: string,
  actorUserId: string | null,
) {
  await orderService.confirmBankTransfer(
    await requireOrderId(orderNumber),
    reference,
    new Date(),
    actorUserId,
  );
  return getOrderDetail(orderNumber);
}
