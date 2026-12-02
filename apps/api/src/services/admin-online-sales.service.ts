import type { OnlineSalesEventDto, OnlineSalesStateDto } from "@soluciones-opticas/shared";
import { ApiError } from "../lib/api-error.js";
import { env } from "../lib/env.js";
import { effectiveOnlineOrders } from "../lib/online-orders.js";
import { isLiveModeBreakerTripped } from "../lib/payments-mode.js";
import { prisma } from "../lib/prisma.js";
import type { UpdateOnlineSalesBody } from "../schemas/admin-online-sales.schema.js";

// RF-18 (ADR-0038): the admin's switch for online orders. The checkout and
// payment code read the same row (lib/online-orders.ts); this file only
// edits it and reports it.

const HISTORY_LIMIT = 20;
type ReasonCode = NonNullable<OnlineSalesStateDto["reasonCode"]>;

const nameOf = (user: { id: string; firstName: string; lastName: string } | null) =>
  user ? { id: user.id, name: `${user.firstName} ${user.lastName}`.trim() } : null;

const actorSelect = { select: { id: true, firstName: true, lastName: true } } as const;

export async function getOnlineSalesState(): Promise<OnlineSalesStateDto> {
  const [row, events] = await Promise.all([
    prisma.onlineSalesState.findUnique({ where: { id: 1 }, include: { updatedBy: actorSelect } }),
    prisma.onlineSalesEvent.findMany({
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: HISTORY_LIMIT,
      include: { actor: actorSelect },
    }),
  ]);
  const effective = effectiveOnlineOrders(row);
  return {
    open: effective.open,
    lockedBy: effective.lockedBy,
    env: env.ONLINE_ORDERS,
    adminPaused: row?.paused ?? true,
    reasonCode: (row?.reasonCode as ReasonCode | null | undefined) ?? null,
    note: row?.note ?? null,
    version: row?.version ?? 1,
    updatedAt: row?.updatedAt.toISOString() ?? null,
    updatedBy: nameOf(row?.updatedBy ?? null),
    history: events.map((event): OnlineSalesEventDto => ({
      id: event.id,
      action: event.action as "PAUSE" | "RESUME",
      reasonCode: event.reasonCode as ReasonCode | null,
      note: event.note,
      versionAfter: event.versionAfter,
      actor: nameOf(event.actor),
      createdAt: event.createdAt.toISOString(),
    })),
  };
}

export async function updateOnlineSalesState(
  body: UpdateOnlineSalesBody,
  actorUserId: string,
): Promise<OnlineSalesStateDto> {
  // Pausing is always allowed (even with the environment closed: it stays in
  // force). Resuming is refused while the environment or barrier C6 close
  // the checkout — the admin never overrides them. Checked first, so a
  // refused attempt leaves no event and no new version.
  if (!body.paused) {
    const locks = effectiveOnlineOrders(
      { paused: false },
      { env: env.ONLINE_ORDERS, breakerTripped: isLiveModeBreakerTripped() },
    );
    if (locks.lockedBy === "ENV_LOCK" || locks.lockedBy === "SAFETY_BREAKER") {
      throw new ApiError(
        409,
        "ONLINE_ORDERS_LOCKED",
        locks.lockedBy === "ENV_LOCK"
          ? "Las compras online están desactivadas en la configuración del servidor. Desde acá no se pueden reanudar."
          : "Las compras online están bloqueadas por seguridad hasta que se revise y se reinicie el servidor. Desde acá no se pueden reanudar.",
      );
    }
  }

  const current = await prisma.onlineSalesState.findUnique({ where: { id: 1 } });
  if (!current) throw ApiError.notFound("No se encontró el estado de las compras online.");
  if (current.paused === body.paused) return getOnlineSalesState(); // no-op: no event

  const reasonCode = body.paused ? (body.reasonCode ?? null) : null;
  const note = body.note ? body.note : null;
  await prisma.$transaction(async (tx) => {
    // Waits for every checkout holding FOR SHARE on the row, then flips it.
    const { count } = await tx.onlineSalesState.updateMany({
      where: { id: 1, version: body.expectedVersion },
      data: {
        paused: body.paused,
        reasonCode,
        note,
        version: { increment: 1 },
        updatedById: actorUserId,
        updatedAt: new Date(),
      },
    });
    if (count !== 1) {
      throw new ApiError(
        409,
        "VERSION_CONFLICT",
        "El estado de las compras online cambió mientras lo editabas. Recargá la página para ver la última versión.",
      );
    }
    await tx.onlineSalesEvent.create({
      data: {
        actorUserId,
        action: body.paused ? "PAUSE" : "RESUME",
        reasonCode,
        note,
        versionAfter: body.expectedVersion + 1,
      },
    });
  });
  // No personal data: ids, action, reason code. The free-text note is not logged.
  console.info(
    `[online-sales] ${JSON.stringify({
      op: body.paused ? "PAUSE" : "RESUME",
      actorUserId,
      reasonCode,
      version: body.expectedVersion + 1,
    })}`,
  );
  return getOnlineSalesState();
}
