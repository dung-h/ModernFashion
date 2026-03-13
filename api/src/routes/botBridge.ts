import { Router } from "express";
import { z } from "zod";
import { appConfig } from "../config";
import { orderCode } from "../lib/helpers";
import { prisma } from "../lib/prisma";

export const botBridgeRouter = Router();

function reject(res: any, status: number, error: string) {
  res.status(status).json({ ok: false, error });
}

botBridgeRouter.use((req, res, next) => {
  const apiKey = req.header("x-api-key") || "";
  if (!appConfig.bridgeApiKey || apiKey !== appConfig.bridgeApiKey) {
    reject(res, 401, "Unauthorized");
    return;
  }
  next();
});

const catalogListSchema = z.object({
  query: z.string().optional(),
  category: z.string().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

botBridgeRouter.post("/catalogList", async (req, res) => {
  try {
    const input = catalogListSchema.parse(req.body || {});
    const skip = (input.page - 1) * input.limit;

    const products = await prisma.product.findMany({
      where: {
        isActive: true,
        ...(input.query
          ? {
              OR: [
                { name: { contains: input.query, mode: "insensitive" } },
                { description: { contains: input.query, mode: "insensitive" } },
              ],
            }
          : {}),
        ...(input.category
          ? {
              category: {
                OR: [
                  { slug: { equals: input.category, mode: "insensitive" } },
                  { name: { equals: input.category, mode: "insensitive" } },
                ],
              },
            }
          : {}),
      },
      include: {
        category: true,
        variants: {
          include: { inventory: true },
          orderBy: { createdAt: "asc" },
          take: 1,
        },
      },
      orderBy: [{ featured: "desc" }, { createdAt: "desc" }],
      skip,
      take: input.limit,
    });

    const items = products.map((p: any) => {
      const variant = p.variants[0];
      return {
        sku: variant?.sku || p.slug.toUpperCase(),
        slug: p.slug,
        name: p.name,
        category: p.category.name,
        priceVnd: variant?.priceVnd || p.priceVnd,
        stockQty: variant?.inventory?.stockQty ?? 0,
      };
    });

    res.json({ ok: true, data: { items } });
  } catch (error: any) {
    reject(res, 400, error?.message || "Invalid request");
  }
});

const catalogGetSchema = z.object({
  sku: z.string().optional(),
  slug: z.string().optional(),
});

botBridgeRouter.post("/catalogGet", async (req, res) => {
  try {
    const input = catalogGetSchema.parse(req.body || {});
    if (!input.sku && !input.slug) {
      reject(res, 400, "sku or slug is required");
      return;
    }

    let product: any = null;
    if (input.sku) {
      const variant = await prisma.productVariant.findUnique({
        where: { sku: input.sku },
        include: {
          product: {
            include: {
              category: true,
              media: { orderBy: [{ sourceType: "desc" }, { createdAt: "desc" }, { sortOrder: "asc" }] },
            },
          },
          inventory: true,
        },
      });
      if (variant) {
        product = {
          sku: variant.sku,
          slug: variant.product.slug,
          name: variant.product.name,
          description: variant.product.description,
          category: variant.product.category.name,
          priceVnd: variant.priceVnd || variant.product.priceVnd,
          stockQty: variant.inventory?.stockQty ?? 0,
          imageUrl: variant.product.media[0]?.url || null,
        };
      }
    } else {
      const p = await prisma.product.findUnique({
        where: { slug: input.slug! },
        include: {
          category: true,
          media: { orderBy: [{ sourceType: "desc" }, { createdAt: "desc" }, { sortOrder: "asc" }] },
          variants: { orderBy: { createdAt: "asc" }, take: 1, include: { inventory: true } },
        },
      });
      if (p) {
        const variant = p.variants[0];
        product = {
          sku: variant?.sku || p.slug.toUpperCase(),
          slug: p.slug,
          name: p.name,
          description: p.description,
          category: p.category.name,
          priceVnd: variant?.priceVnd || p.priceVnd,
          stockQty: variant?.inventory?.stockQty ?? 0,
          imageUrl: p.media[0]?.url || null,
        };
      }
    }

    if (!product) {
      reject(res, 404, "Product not found");
      return;
    }

    res.json({ ok: true, data: product });
  } catch (error: any) {
    reject(res, 400, error?.message || "Invalid request");
  }
});

const orderCreateSchema = z.object({
  userId: z.string().optional(),
  customerName: z.string().optional(),
  customerPhone: z.string().optional(),
  customerAddress: z.string().optional(),
  note: z.string().optional(),
  items: z
    .array(
      z.object({
        sku: z.string().min(1),
        quantity: z.coerce.number().int().min(1).max(99).default(1),
      }),
    )
    .min(1),
});

async function resolveBridgeUser(): Promise<string> {
  const email = "bridge@modernfashion.local";
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) return existing.id;
  const user = await prisma.user.create({
    data: {
      email,
      fullName: "Bridge Customer",
      role: "customer",
      passwordHash: "bridge-no-login",
    },
  });
  await prisma.cart.upsert({
    where: { userId: user.id },
    update: {},
    create: { userId: user.id },
  });
  return user.id;
}

botBridgeRouter.post("/orderCreate", async (req, res) => {
  try {
    const input = orderCreateSchema.parse(req.body || {});

    const variants = await prisma.productVariant.findMany({
      where: { sku: { in: input.items.map((i) => i.sku) } },
      include: { product: true },
    });

    if (variants.length === 0) {
      reject(res, 400, "No valid items");
      return;
    }

    const variantMap = new Map<string, any>(variants.map((v: any) => [v.sku, v]));
    const orderItems = input.items
      .map((item: any) => {
        const variant = variantMap.get(item.sku);
        if (!variant) return null;
        const unitPrice = variant.priceVnd || variant.product.priceVnd;
        return {
          productId: variant.productId,
          variantId: variant.id,
          itemName: variant.product.name,
          unitPrice,
          quantity: item.quantity,
          lineTotal: unitPrice * item.quantity,
        };
      })
      .filter(Boolean) as Array<{
      productId: string;
      variantId: string;
      itemName: string;
      unitPrice: number;
      quantity: number;
      lineTotal: number;
    }>;

    if (!orderItems.length) {
      reject(res, 400, "No valid items");
      return;
    }

    const subtotalVnd = orderItems.reduce((sum, i) => sum + i.lineTotal, 0);
    const shippingVnd = subtotalVnd >= 1500000 ? 0 : 30000;
    const totalVnd = subtotalVnd + shippingVnd;

    const userId = await resolveBridgeUser();

    const order = await prisma.order.create({
      data: {
        orderCode: orderCode("MFB"),
        userId,
        customerName: (input.customerName || "Khách bot").trim(),
        customerPhone: (input.customerPhone || "0000000000").trim(),
        customerAddress: (input.customerAddress || "Chưa cung cấp").trim(),
        note: input.note?.trim() || null,
        subtotalVnd,
        shippingVnd,
        totalVnd,
        items: {
          create: orderItems,
        },
        statusEvents: {
          create: {
            to: "pending",
            note: "Created from bot bridge",
          },
        },
      },
      include: {
        items: true,
      },
    });

    res.status(201).json({
      ok: true,
      data: {
        orderCode: order.orderCode,
        status: order.status,
        totalVnd: order.totalVnd,
        subtotalVnd: order.subtotalVnd,
        shippingVnd: order.shippingVnd,
      },
    });
  } catch (error: any) {
    reject(res, 400, error?.message || "Invalid request");
  }
});

const orderGetSchema = z.object({
  orderCode: z.string().min(3),
});

botBridgeRouter.post("/orderGet", async (req, res) => {
  try {
    const input = orderGetSchema.parse(req.body || {});
    const order = await prisma.order.findUnique({
      where: { orderCode: input.orderCode },
      include: {
        items: {
          include: {
            variant: true,
            product: true,
          },
        },
        statusEvents: { orderBy: { createdAt: "desc" }, take: 1 },
      },
    });

    if (!order) {
      reject(res, 404, "Order not found");
      return;
    }

    res.json({
      ok: true,
      data: {
        orderCode: order.orderCode,
        status: order.status,
        customerName: order.customerName,
        customerPhone: order.customerPhone,
        customerAddress: order.customerAddress,
        totalVnd: order.totalVnd,
        items: order.items.map((item: any) => ({
          name: item.itemName,
          sku: item.variant?.sku,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
        })),
      },
    });
  } catch (error: any) {
    reject(res, 400, error?.message || "Invalid request");
  }
});

const faqSchema = z.object({
  query: z.string().min(2),
});

botBridgeRouter.post("/faqAnswer", async (req, res) => {
  try {
    const input = faqSchema.parse(req.body || {});

    const faq = await prisma.fAQ.findFirst({
      where: {
        isPublic: true,
        OR: [
          { question: { contains: input.query, mode: "insensitive" } },
          { answer: { contains: input.query, mode: "insensitive" } },
        ],
      },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    });

    if (faq) {
      res.json({ ok: true, data: { answer: faq.answer } });
      return;
    }

    const kb = await prisma.chatbotKnowledge.findFirst({
      where: {
        isPublic: true,
        OR: [
          { title: { contains: input.query, mode: "insensitive" } },
          { content: { contains: input.query, mode: "insensitive" } },
        ],
      },
      orderBy: { updatedAt: "desc" },
    });

    if (!kb) {
      res.json({ ok: true, data: { answer: "Mình chưa có thông tin này, bạn để lại số điện thoại để tư vấn viên hỗ trợ nhé." } });
      return;
    }

    res.json({ ok: true, data: { answer: kb.content } });
  } catch (error: any) {
    reject(res, 400, error?.message || "Invalid request");
  }
});
