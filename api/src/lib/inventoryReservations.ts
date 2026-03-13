import { Prisma } from "@prisma/client";
import { appConfig } from "../config";
import { prisma } from "./prisma";

type DbClient = Prisma.TransactionClient | typeof prisma;

export class InventoryReservationError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export function reservationExpiresAt(now = new Date()): Date {
  return new Date(now.getTime() + appConfig.inventoryReservationTtlSec * 1000);
}

export async function releaseExpiredReservations(db: DbClient, now = new Date()): Promise<number> {
  const result = await db.inventoryReservation.updateMany({
    where: {
      status: "active",
      expiresAt: { lte: now },
    },
    data: {
      status: "released",
      releasedAt: now,
      quantity: 0,
      expiresAt: now,
    },
  });

  return result.count;
}

export function aggregateVariantDemand(
  items: Array<{ variantId: string | null | undefined; quantity: number }>,
): Map<string, number> {
  const demand = new Map<string, number>();
  for (const item of items) {
    if (!item.variantId) {
      continue;
    }
    demand.set(item.variantId, (demand.get(item.variantId) || 0) + Math.max(0, item.quantity));
  }
  return demand;
}

export async function assertVariantReservable(
  db: DbClient,
  params: {
    userId: string;
    variantId: string;
    desiredQty: number;
    now?: Date;
  },
): Promise<void> {
  const now = params.now || new Date();
  await releaseExpiredReservations(db, now);

  const [inventory, reservations] = await Promise.all([
    db.inventory.findUnique({
      where: { variantId: params.variantId },
      select: { stockQty: true },
    }),
    db.inventoryReservation.findMany({
      where: {
        variantId: params.variantId,
        status: "active",
        expiresAt: { gt: now },
      },
      select: {
        userId: true,
        quantity: true,
      },
    }),
  ]);

  if (!inventory) {
    throw new InventoryReservationError("INVENTORY_NOT_FOUND", "Inventory not found");
  }

  let reservedByOthers = 0;
  for (const row of reservations) {
    if (row.userId !== params.userId) {
      reservedByOthers += row.quantity;
    }
  }

  const availableForUser = Math.max(0, inventory.stockQty - reservedByOthers);
  if (params.desiredQty > availableForUser) {
    throw new InventoryReservationError("OUT_OF_STOCK", "One or more items are out of stock");
  }
}

export async function syncUserReservationsWithDemand(
  db: DbClient,
  params: {
    userId: string;
    demand: Map<string, number>;
    now?: Date;
  },
): Promise<void> {
  const now = params.now || new Date();
  await releaseExpiredReservations(db, now);

  for (const [variantId, qty] of params.demand.entries()) {
    if (qty <= 0) {
      continue;
    }

    await assertVariantReservable(db, {
      userId: params.userId,
      variantId,
      desiredQty: qty,
      now,
    });

    await db.inventoryReservation.upsert({
      where: {
        userId_variantId: {
          userId: params.userId,
          variantId,
        },
      },
      create: {
        userId: params.userId,
        variantId,
        quantity: qty,
        status: "active",
        expiresAt: reservationExpiresAt(now),
      },
      update: {
        quantity: qty,
        status: "active",
        expiresAt: reservationExpiresAt(now),
        releasedAt: null,
        consumedAt: null,
        orderId: null,
      },
    });
  }

  const keepVariantIds = [...params.demand.keys()];
  await db.inventoryReservation.updateMany({
    where: {
      userId: params.userId,
      status: "active",
      ...(keepVariantIds.length
        ? {
            variantId: {
              notIn: keepVariantIds,
            },
          }
        : {}),
    },
    data: {
      status: "released",
      releasedAt: now,
      quantity: 0,
      expiresAt: now,
    },
  });
}

export async function consumeUserReservationsForVariants(
  db: DbClient,
  params: {
    userId: string;
    variantIds: string[];
    orderId: string;
    now?: Date;
  },
): Promise<void> {
  if (!params.variantIds.length) {
    return;
  }

  const now = params.now || new Date();
  await db.inventoryReservation.updateMany({
    where: {
      userId: params.userId,
      status: "active",
      variantId: { in: params.variantIds },
    },
    data: {
      status: "consumed",
      orderId: params.orderId,
      consumedAt: now,
      expiresAt: now,
    },
  });
}
