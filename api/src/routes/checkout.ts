import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { Router } from "express";
import { z } from "zod";
import { orderCode } from "../lib/helpers";
import {
  aggregateVariantDemand,
  consumeUserReservationsForVariants,
  releaseExpiredReservations,
} from "../lib/inventoryReservations";
import { prisma } from "../lib/prisma";

export const checkoutRouter = Router();

const IDEMPOTENCY_HEADER = "x-idempotency-key";

const checkoutSchema = z.object({
  customerName: z.string().min(2),
  customerPhone: z.string().min(6),
  customerAddress: z.string().min(8),
  note: z.string().max(500).optional(),
  paymentMethod: z.enum(["cod", "bank_transfer", "mock_gateway"]).default("cod"),
});

class CheckoutHttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function normalizeString(value: string | undefined): string {
  return (value || "").replace(/\s+/g, " ").trim();
}

function normalizeIdempotencyKey(raw: string | undefined): string | null {
  if (!raw) {
    return null;
  }
  const value = raw.trim();
  if (!value) {
    return null;
  }
  if (value.length > 120) {
    return value.slice(0, 120);
  }
  return value;
}

function buildRequestHash(payload: {
  userId: string;
  customerName: string;
  customerPhone: string;
  customerAddress: string;
  note: string;
  paymentMethod: string;
  items: Array<{ productId: string; variantId: string | null; quantity: number; unitPrice: number }>;
}): string {
  const stable = {
    userId: payload.userId,
    customerName: payload.customerName,
    customerPhone: payload.customerPhone,
    customerAddress: payload.customerAddress,
    note: payload.note,
    paymentMethod: payload.paymentMethod,
    items: [...payload.items].sort((a, b) => {
      const aKey = `${a.productId}:${a.variantId || ""}`;
      const bKey = `${b.productId}:${b.variantId || ""}`;
      return aKey.localeCompare(bKey);
    }),
  };

  return createHash("sha256").update(JSON.stringify(stable)).digest("hex");
}

function isPrismaKnownError(error: unknown): error is Prisma.PrismaClientKnownRequestError {
  return error instanceof Prisma.PrismaClientKnownRequestError;
}

checkoutRouter.post("/", async (req, res) => {
  const userId = req.auth?.sub;
  if (!userId) {
    res.status(401).json({ ok: false, error: "Unauthorized" });
    return;
  }

  try {
    const input = checkoutSchema.parse(req.body);
    const normalizedInput = {
      customerName: normalizeString(input.customerName),
      customerPhone: normalizeString(input.customerPhone),
      customerAddress: normalizeString(input.customerAddress),
      note: normalizeString(input.note),
      paymentMethod: input.paymentMethod,
    };

    const idempotencyKey =
      normalizeIdempotencyKey(req.header(IDEMPOTENCY_HEADER) || undefined) ||
      `auto-${createHash("sha256").update(JSON.stringify({ userId, ...normalizedInput })).digest("hex").slice(0, 40)}`;

    const result = await prisma.$transaction(
      async (tx: any) => {
        const now = new Date();
        await releaseExpiredReservations(tx, now);

        const existing = await tx.checkoutIdempotency.findUnique({
          where: {
            userId_idempotencyKey: {
              userId,
              idempotencyKey,
            },
          },
        });

        if (existing) {
          if (existing.orderId) {
            const replay = await tx.order.findUnique({
              where: { id: existing.orderId },
              include: {
                items: true,
                statusEvents: { orderBy: { createdAt: "desc" }, take: 1 },
              },
            });

            if (replay) {
              const sameProfile =
                replay.customerName === normalizedInput.customerName &&
                replay.customerPhone === normalizedInput.customerPhone &&
                replay.customerAddress === normalizedInput.customerAddress &&
                (replay.note || "") === normalizedInput.note &&
                replay.paymentMethod === normalizedInput.paymentMethod;

              if (!sameProfile) {
                throw new CheckoutHttpError(
                  409,
                  "IDEMPOTENCY_CONFLICT",
                  "Idempotency key conflict for different payload",
                );
              }

              const currentCart = await tx.cart.findUnique({
                where: { userId },
                include: {
                  items: {
                    include: {
                      product: true,
                      variant: true,
                    },
                  },
                },
              });

              if (currentCart && currentCart.items.length > 0) {
                const replaySnapshot = JSON.stringify(
                  [...replay.items]
                    .map((item: any) => ({
                      productId: item.productId,
                      variantId: item.variantId || null,
                      quantity: item.quantity,
                      unitPrice: item.unitPrice,
                    }))
                    .sort((a, b) => {
                      const aKey = `${a.productId}:${a.variantId || ""}`;
                      const bKey = `${b.productId}:${b.variantId || ""}`;
                      return aKey.localeCompare(bKey);
                    }),
                );

                const cartSnapshot = JSON.stringify(
                  [...currentCart.items]
                    .map((item: any) => ({
                      productId: item.productId,
                      variantId: item.variantId || null,
                      quantity: item.quantity,
                      unitPrice: item.variant?.priceVnd ?? item.product.priceVnd,
                    }))
                    .sort((a, b) => {
                      const aKey = `${a.productId}:${a.variantId || ""}`;
                      const bKey = `${b.productId}:${b.variantId || ""}`;
                      return aKey.localeCompare(bKey);
                    }),
                );

                if (replaySnapshot !== cartSnapshot) {
                  throw new CheckoutHttpError(
                    409,
                    "IDEMPOTENCY_CONFLICT",
                    "Idempotency key conflict for different payload",
                  );
                }
              }

              return {
                order: replay,
                replayed: true,
              };
            }
          }

          throw new CheckoutHttpError(409, "CHECKOUT_IN_PROGRESS", "Checkout is already processing");
        }

        const cart = await tx.cart.findUnique({
          where: { userId },
          include: {
            items: {
              include: {
                product: true,
                variant: true,
              },
            },
          },
        });

        if (!cart || cart.items.length === 0) {
          throw new CheckoutHttpError(400, "CART_EMPTY", "Cart is empty");
        }

        const orderItems = cart.items.map((item: any) => {
          const unitPrice = item.variant?.priceVnd ?? item.product.priceVnd;
          return {
            productId: item.productId,
            variantId: item.variantId,
            itemName: item.product.name,
            unitPrice,
            quantity: item.quantity,
            lineTotal: unitPrice * item.quantity,
          };
        });

        const subtotalVnd = orderItems.reduce((sum: number, item: any) => sum + item.lineTotal, 0);
        const shippingVnd = subtotalVnd >= 1500000 ? 0 : 30000;
        const totalVnd = subtotalVnd + shippingVnd;

        const requestHash = buildRequestHash({
          userId,
          customerName: normalizedInput.customerName,
          customerPhone: normalizedInput.customerPhone,
          customerAddress: normalizedInput.customerAddress,
          note: normalizedInput.note,
          paymentMethod: normalizedInput.paymentMethod,
          items: orderItems.map((item: any) => ({
            productId: item.productId,
            variantId: item.variantId,
            quantity: item.quantity,
            unitPrice: item.unitPrice,
          })),
        });

        await tx.checkoutIdempotency.create({
          data: {
            userId,
            idempotencyKey,
            requestHash,
          },
        });

        const variantDemand = aggregateVariantDemand(
          orderItems.map((item: any) => ({
            variantId: item.variantId,
            quantity: item.quantity,
          })),
        );
        const variantIds = [...variantDemand.keys()];

        if (variantIds.length) {
          const [inventories, activeReservations] = await Promise.all([
            tx.inventory.findMany({
              where: { variantId: { in: variantIds } },
              select: {
                variantId: true,
                stockQty: true,
              },
            }),
            tx.inventoryReservation.findMany({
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
            }),
          ]);

          const inventoryByVariant = new Map<string, number>();
          for (const row of inventories) {
            inventoryByVariant.set(row.variantId, row.stockQty);
          }

          const reservedByOthers = new Map<string, number>();
          for (const row of activeReservations) {
            if (row.userId === userId) {
              continue;
            }
            reservedByOthers.set(row.variantId, (reservedByOthers.get(row.variantId) || 0) + row.quantity);
          }

          for (const [variantId, quantity] of variantDemand.entries()) {
            const stockQty = inventoryByVariant.get(variantId);
            if (stockQty === undefined) {
              throw new CheckoutHttpError(409, "OUT_OF_STOCK", "One or more items are out of stock");
            }
            const availableForCheckout = Math.max(0, stockQty - (reservedByOthers.get(variantId) || 0));
            if (quantity > availableForCheckout) {
              throw new CheckoutHttpError(409, "OUT_OF_STOCK", "One or more items are out of stock");
            }
          }
        }

        for (const [variantId, quantity] of variantDemand.entries()) {
          const reserved = await tx.inventory.updateMany({
            where: {
              variantId,
              stockQty: { gte: quantity },
            },
            data: {
              stockQty: { decrement: quantity },
            },
          });

          if (reserved.count === 0) {
            throw new CheckoutHttpError(409, "OUT_OF_STOCK", "One or more items are out of stock");
          }
        }

        const created = await tx.order.create({
          data: {
            orderCode: orderCode("MF"),
            userId,
            customerName: normalizedInput.customerName,
            customerPhone: normalizedInput.customerPhone,
            customerAddress: normalizedInput.customerAddress,
            note: normalizedInput.note || null,
            paymentMethod: normalizedInput.paymentMethod,
            paymentStatus: normalizedInput.paymentMethod === "cod" ? "unpaid" : "pending",
            subtotalVnd,
            shippingVnd,
            totalVnd,
            items: {
              create: orderItems,
            },
            statusEvents: {
              create: {
                to: "pending",
                note: "Checkout created",
              },
            },
          },
          include: {
            items: true,
            statusEvents: { orderBy: { createdAt: "desc" }, take: 1 },
          },
        });

        await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
        await consumeUserReservationsForVariants(tx, {
          userId,
          variantIds,
          orderId: created.id,
          now,
        });

        await tx.checkoutIdempotency.update({
          where: {
            userId_idempotencyKey: {
              userId,
              idempotencyKey,
            },
          },
          data: {
            orderId: created.id,
            responseJson: JSON.stringify({
              orderCode: created.orderCode,
              totalVnd: created.totalVnd,
            }),
          },
        });

        return {
          order: created,
          replayed: false,
        };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      },
    );

    res.status(result.replayed ? 200 : 201).json({
      ok: true,
      data: result.order,
      meta: {
        replayed: result.replayed,
        idempotencyKey,
      },
    });
  } catch (error: any) {
    if (error instanceof CheckoutHttpError) {
      res.status(error.status).json({ ok: false, error: error.message, code: error.code });
      return;
    }

    if (isPrismaKnownError(error) && error.code === "P2002") {
      res.status(409).json({ ok: false, error: "Idempotency key already used", code: "IDEMPOTENCY_CONFLICT" });
      return;
    }

    if (isPrismaKnownError(error) && error.code === "P2034") {
      res.status(409).json({ ok: false, error: "Concurrent checkout conflict, please retry", code: "CHECKOUT_RETRY" });
      return;
    }

    res.status(400).json({ ok: false, error: error?.message || "Invalid request" });
  }
});
