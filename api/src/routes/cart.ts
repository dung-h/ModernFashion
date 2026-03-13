import { Router } from "express";
import { z } from "zod";
import {
  aggregateVariantDemand,
  assertVariantReservable,
  InventoryReservationError,
  releaseExpiredReservations,
  syncUserReservationsWithDemand,
} from "../lib/inventoryReservations";
import { prisma } from "../lib/prisma";

export const cartRouter = Router();

const addItemSchema = z.object({
  productId: z.string().min(1),
  variantId: z.string().optional(),
  quantity: z.coerce.number().int().min(1).max(99).default(1),
});

const updateItemSchema = z.object({
  quantity: z.coerce.number().int().min(1).max(99),
});

async function getOrCreateCart(userId: string) {
  const existing = await prisma.cart.findUnique({ where: { userId } });
  if (existing) {
    return existing;
  }
  return prisma.cart.create({ data: { userId } });
}

async function syncCartReservations(userId: string, cartId: string) {
  const cartItems = await prisma.cartItem.findMany({
    where: { cartId },
    select: {
      variantId: true,
      quantity: true,
    },
  });

  const demand = aggregateVariantDemand(
    cartItems.map((item) => ({
      variantId: item.variantId,
      quantity: item.quantity,
    })),
  );

  await syncUserReservationsWithDemand(prisma, { userId, demand });
}

async function readCart(userId: string) {
  const now = new Date();
  const cart = await prisma.cart.findUnique({
    where: { userId },
    include: {
      items: {
        include: {
          product: {
            include: {
              media: { orderBy: [{ sourceType: "desc" }, { createdAt: "desc" }, { sortOrder: "asc" }], take: 1 },
              category: true,
            },
          },
          variant: {
            include: {
              inventory: true,
            },
          },
        },
        orderBy: { createdAt: "desc" },
      },
    },
  });

  if (!cart) {
    return { items: [], summary: { subtotalVnd: 0, count: 0 } };
  }

  const variantIds = [...new Set(cart.items.map((item) => item.variantId).filter((id): id is string => Boolean(id)))];
  const activeReservations = variantIds.length
    ? await prisma.inventoryReservation.findMany({
        where: {
          variantId: { in: variantIds },
          status: "active",
          expiresAt: { gt: now },
        },
        select: {
          variantId: true,
          userId: true,
          quantity: true,
        },
      })
    : [];

  const reservedByOthers = new Map<string, number>();
  for (const row of activeReservations) {
    if (row.userId === userId) {
      continue;
    }
    reservedByOthers.set(row.variantId, (reservedByOthers.get(row.variantId) || 0) + row.quantity);
  }

  const items = cart.items.map((item: any) => {
    const unitPrice = item.variant?.priceVnd || item.product.priceVnd;
    const stockQtyRaw = item.variant?.inventory?.stockQty ?? 0;
    const stockQtyAvailable = item.variant
      ? Math.max(0, stockQtyRaw - (reservedByOthers.get(item.variant.id) || 0))
      : 0;

    return {
      id: item.id,
      productId: item.productId,
      variantId: item.variantId,
      quantity: item.quantity,
      unitPrice,
      lineTotal: unitPrice * item.quantity,
      product: {
        id: item.product.id,
        slug: item.product.slug,
        name: item.product.name,
        imageUrl: item.product.media[0]?.url || null,
        category: item.product.category.name,
      },
      variant: item.variant
        ? {
            id: item.variant.id,
            sku: item.variant.sku,
            color: item.variant.color,
            size: item.variant.size,
            stockQty: stockQtyAvailable,
          }
        : null,
    };
  });

  const subtotalVnd = items.reduce((sum: number, item: any) => sum + item.lineTotal, 0);
  return {
    items,
    summary: {
      subtotalVnd,
      count: items.reduce((sum: number, i: any) => sum + i.quantity, 0),
    },
  };
}

cartRouter.get("/", async (req, res) => {
  const userId = req.auth?.sub;
  if (!userId) {
    res.status(401).json({ ok: false, error: "Unauthorized" });
    return;
  }

  await getOrCreateCart(userId);
  await releaseExpiredReservations(prisma);
  const data = await readCart(userId);
  res.json({ ok: true, data });
});

cartRouter.post("/items", async (req, res) => {
  const userId = req.auth?.sub;
  if (!userId) {
    res.status(401).json({ ok: false, error: "Unauthorized" });
    return;
  }

  try {
    const input = addItemSchema.parse(req.body);
    const product = await prisma.product.findUnique({ where: { id: input.productId } });
    if (!product || !product.isActive) {
      res.status(404).json({ ok: false, error: "Product not found" });
      return;
    }

    if (input.variantId) {
      const variant = await prisma.productVariant.findUnique({ where: { id: input.variantId } });
      if (!variant || variant.productId !== product.id) {
        res.status(400).json({ ok: false, error: "Invalid variant" });
        return;
      }
    }

    const cart = await getOrCreateCart(userId);
    const existing = await prisma.cartItem.findFirst({
      where: {
        cartId: cart.id,
        productId: input.productId,
        variantId: input.variantId || null,
      },
    });

    if (input.variantId) {
      const nextQty = existing ? Math.min(99, existing.quantity + input.quantity) : input.quantity;
      await assertVariantReservable(prisma, {
        userId,
        variantId: input.variantId,
        desiredQty: nextQty,
      });
    }

    if (existing) {
      await prisma.cartItem.update({
        where: { id: existing.id },
        data: { quantity: Math.min(99, existing.quantity + input.quantity) },
      });
    } else {
      await prisma.cartItem.create({
        data: {
          cartId: cart.id,
          productId: input.productId,
          variantId: input.variantId || null,
          quantity: input.quantity,
        },
      });
    }

    await syncCartReservations(userId, cart.id);
    const data = await readCart(userId);
    res.status(201).json({ ok: true, data });
  } catch (error: any) {
    if (error instanceof InventoryReservationError && error.code === "OUT_OF_STOCK") {
      res.status(409).json({ ok: false, error: error.message, code: error.code });
      return;
    }
    res.status(400).json({ ok: false, error: error?.message || "Invalid request" });
  }
});

cartRouter.patch("/items/:id", async (req, res) => {
  const userId = req.auth?.sub;
  if (!userId) {
    res.status(401).json({ ok: false, error: "Unauthorized" });
    return;
  }

  try {
    const input = updateItemSchema.parse(req.body);
    const cart = await getOrCreateCart(userId);
    const item = await prisma.cartItem.findUnique({ where: { id: req.params.id } });
    if (!item || item.cartId !== cart.id) {
      res.status(404).json({ ok: false, error: "Cart item not found" });
      return;
    }

    if (item.variantId) {
      await assertVariantReservable(prisma, {
        userId,
        variantId: item.variantId,
        desiredQty: input.quantity,
      });
    }

    await prisma.cartItem.update({ where: { id: item.id }, data: { quantity: input.quantity } });
    await syncCartReservations(userId, cart.id);
    const data = await readCart(userId);
    res.json({ ok: true, data });
  } catch (error: any) {
    if (error instanceof InventoryReservationError && error.code === "OUT_OF_STOCK") {
      res.status(409).json({ ok: false, error: error.message, code: error.code });
      return;
    }
    res.status(400).json({ ok: false, error: error?.message || "Invalid request" });
  }
});

cartRouter.delete("/items/:id", async (req, res) => {
  const userId = req.auth?.sub;
  if (!userId) {
    res.status(401).json({ ok: false, error: "Unauthorized" });
    return;
  }

  const cart = await getOrCreateCart(userId);
  const item = await prisma.cartItem.findUnique({ where: { id: req.params.id } });
  if (!item || item.cartId !== cart.id) {
    res.status(404).json({ ok: false, error: "Cart item not found" });
    return;
  }

  await prisma.cartItem.delete({ where: { id: item.id } });
  await syncCartReservations(userId, cart.id);
  const data = await readCart(userId);
  res.json({ ok: true, data });
});
