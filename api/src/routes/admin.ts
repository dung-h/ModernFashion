import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { slugify } from "../lib/helpers";

export const adminRouter = Router();

const productCreateSchema = z.object({
  name: z.string().min(2),
  slug: z.string().optional(),
  description: z.string().min(10),
  priceVnd: z.coerce.number().int().min(1000),
  compareAtVnd: z.coerce.number().int().min(0).optional(),
  categoryId: z.string().min(1),
  featured: z.boolean().optional(),
  isActive: z.boolean().optional(),
  sku: z.string().min(2).optional(),
  size: z.string().optional(),
  color: z.string().optional(),
  stockQty: z.coerce.number().int().min(0).optional(),
  imageUrl: z.string().url().optional(),
});

const productUpdateSchema = productCreateSchema.partial();
const categorySchema = z.object({ name: z.string().min(2), slug: z.string().optional(), description: z.string().optional() });
const orderStatusSchema = z.object({ status: z.enum(["pending", "confirmed", "paid", "shipping", "completed", "cancelled"]), note: z.string().optional() });
const userRoleSchema = z.object({ role: z.enum(["customer", "admin"]) });
const postSchema = z.object({
  title: z.string().min(3),
  slug: z.string().optional(),
  excerpt: z.string().optional(),
  content: z.string().min(10),
  coverImage: z.string().url().optional(),
  categoryId: z.string().optional(),
  published: z.boolean().optional(),
});
const faqSchema = z.object({ question: z.string().min(5), answer: z.string().min(5), isPublic: z.boolean().optional(), sortOrder: z.coerce.number().int().optional() });
const replySchema = z.object({ message: z.string().min(3).max(2000) });
const knowledgeSchema = z.object({ key: z.string().min(2), title: z.string().min(2), content: z.string().min(5), category: z.string().optional(), isPublic: z.boolean().optional() });
const themeSchema = z.object({ themeKey: z.enum(["luxury_editorial", "street_neon", "minimal_sand"]) });

adminRouter.get("/dashboard", async (_req, res) => {
  const [users, products, orders, contacts, posts, tryonJobs] = await Promise.all([
    prisma.user.count(),
    prisma.product.count(),
    prisma.order.count(),
    prisma.contactTicket.count({ where: { status: "open" } }),
    prisma.post.count(),
    prisma.tryOnJob.count(),
  ]);

  res.json({
    ok: true,
    data: {
      users,
      products,
      orders,
      openContacts: contacts,
      posts,
      tryonJobs,
    },
  });
});

adminRouter.get("/products", async (req, res) => {
  const page = Math.max(1, Number(req.query.page || 1));
  const limit = Math.min(50, Math.max(1, Number(req.query.limit || 20)));
  const skip = (page - 1) * limit;

  const [items, total] = await Promise.all([
    prisma.product.findMany({
      include: {
        category: true,
        variants: { include: { inventory: true } },
        media: { orderBy: [{ sourceType: "desc" }, { createdAt: "desc" }, { sortOrder: "asc" }], take: 1 },
      },
      orderBy: { updatedAt: "desc" },
      skip,
      take: limit,
    }),
    prisma.product.count(),
  ]);

  res.json({ ok: true, data: { items, pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } } });
});

adminRouter.post("/products", async (req, res) => {
  try {
    const input = productCreateSchema.parse(req.body);
    const slug = input.slug ? slugify(input.slug) : slugify(input.name);
    const exists = await prisma.product.findUnique({ where: { slug } });
    if (exists) {
      res.status(409).json({ ok: false, error: "Product slug already exists" });
      return;
    }

    const created = await prisma.$transaction(async (tx: any) => {
      const product = await tx.product.create({
        data: {
          slug,
          name: input.name,
          description: input.description,
          priceVnd: input.priceVnd,
          compareAtVnd: input.compareAtVnd || null,
          categoryId: input.categoryId,
          featured: Boolean(input.featured),
          isActive: input.isActive ?? true,
        },
      });

      if (input.sku) {
        const variant = await tx.productVariant.create({
          data: {
            productId: product.id,
            sku: input.sku,
            color: input.color || null,
            size: input.size || null,
          },
        });
        await tx.inventory.create({
          data: {
            variantId: variant.id,
            stockQty: input.stockQty ?? 0,
          },
        });
      }

      if (input.imageUrl) {
        await tx.productMedia.create({
          data: {
            productId: product.id,
            sourceType: "curated",
            status: "ready",
            url: input.imageUrl,
            altText: input.name,
          },
        });
      }

      return tx.product.findUnique({
        where: { id: product.id },
        include: {
          category: true,
          variants: { include: { inventory: true } },
          media: { orderBy: [{ sourceType: "desc" }, { createdAt: "desc" }, { sortOrder: "asc" }] },
        },
      });
    });

    res.status(201).json({ ok: true, data: created });
  } catch (error: any) {
    res.status(400).json({ ok: false, error: error?.message || "Invalid request" });
  }
});

adminRouter.patch("/products/:id", async (req, res) => {
  try {
    const input = productUpdateSchema.parse(req.body);

    const current = await prisma.product.findUnique({ where: { id: req.params.id } });
    if (!current) {
      res.status(404).json({ ok: false, error: "Product not found" });
      return;
    }

    const nextSlug = input.slug ? slugify(input.slug) : undefined;
    if (nextSlug && nextSlug !== current.slug) {
      const conflict = await prisma.product.findUnique({ where: { slug: nextSlug } });
      if (conflict) {
        res.status(409).json({ ok: false, error: "Slug already exists" });
        return;
      }
    }

    const updated = await prisma.product.update({
      where: { id: current.id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.priceVnd !== undefined ? { priceVnd: input.priceVnd } : {}),
        ...(input.compareAtVnd !== undefined ? { compareAtVnd: input.compareAtVnd } : {}),
        ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
        ...(input.featured !== undefined ? { featured: input.featured } : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        ...(nextSlug ? { slug: nextSlug } : {}),
      },
      include: {
        category: true,
        variants: { include: { inventory: true } },
        media: { orderBy: [{ sourceType: "desc" }, { createdAt: "desc" }, { sortOrder: "asc" }] },
      },
    });

    res.json({ ok: true, data: updated });
  } catch (error: any) {
    res.status(400).json({ ok: false, error: error?.message || "Invalid request" });
  }
});

adminRouter.delete("/products/:id", async (req, res) => {
  const current = await prisma.product.findUnique({ where: { id: req.params.id } });
  if (!current) {
    res.status(404).json({ ok: false, error: "Product not found" });
    return;
  }

  await prisma.product.update({ where: { id: current.id }, data: { isActive: false } });
  res.json({ ok: true });
});

adminRouter.get("/categories", async (_req, res) => {
  const items = await prisma.category.findMany({ orderBy: [{ sortOrder: "asc" }, { name: "asc" }] });
  res.json({ ok: true, data: items });
});

adminRouter.post("/categories", async (req, res) => {
  try {
    const input = categorySchema.parse(req.body);
    const slug = input.slug ? slugify(input.slug) : slugify(input.name);
    const exists = await prisma.category.findUnique({ where: { slug } });
    if (exists) {
      res.status(409).json({ ok: false, error: "Category slug already exists" });
      return;
    }

    const created = await prisma.category.create({
      data: {
        name: input.name,
        slug,
        description: input.description || null,
      },
    });

    res.status(201).json({ ok: true, data: created });
  } catch (error: any) {
    res.status(400).json({ ok: false, error: error?.message || "Invalid request" });
  }
});

adminRouter.get("/orders", async (req, res) => {
  const status = String(req.query.status || "").trim();
  const items = await prisma.order.findMany({
    where: status ? { status: status as any } : undefined,
    include: {
      user: { select: { id: true, email: true, fullName: true } },
      items: { take: 3 },
      statusEvents: { orderBy: { createdAt: "desc" }, take: 1 },
    },
    orderBy: { createdAt: "desc" },
    take: 200,
  });

  res.json({ ok: true, data: items });
});

adminRouter.patch("/orders/:id/status", async (req, res) => {
  try {
    const input = orderStatusSchema.parse(req.body);
    const existing = await prisma.order.findUnique({
      where: { id: req.params.id },
      include: {
        items: {
          select: {
            variantId: true,
            quantity: true,
          },
        },
      },
    });
    if (!existing) {
      res.status(404).json({ ok: false, error: "Order not found" });
      return;
    }

    if (existing.status === "cancelled" && input.status !== "cancelled") {
      res.status(409).json({ ok: false, error: "Cancelled order cannot be reopened" });
      return;
    }

    const updated = await prisma.$transaction(async (tx: any) => {
      const order = await tx.order.update({
        where: { id: existing.id },
        data: { status: input.status },
      });
      await tx.orderStatusEvent.create({
        data: {
          orderId: existing.id,
          from: existing.status,
          to: input.status,
          note: input.note || null,
        },
      });

      if (existing.status !== "cancelled" && input.status === "cancelled") {
        const restockDemand = new Map<string, number>();
        for (const item of existing.items) {
          if (!item.variantId) {
            continue;
          }
          restockDemand.set(item.variantId, (restockDemand.get(item.variantId) || 0) + item.quantity);
        }

        for (const [variantId, quantity] of restockDemand.entries()) {
          await tx.inventory.updateMany({
            where: { variantId },
            data: {
              stockQty: { increment: quantity },
            },
          });
        }
      }

      return order;
    });

    res.json({ ok: true, data: updated });
  } catch (error: any) {
    res.status(400).json({ ok: false, error: error?.message || "Invalid request" });
  }
});

adminRouter.get("/users", async (_req, res) => {
  const items = await prisma.user.findMany({
    select: {
      id: true,
      email: true,
      fullName: true,
      phone: true,
      role: true,
      createdAt: true,
    },
    orderBy: { createdAt: "desc" },
    take: 500,
  });
  res.json({ ok: true, data: items });
});

adminRouter.patch("/users/:id/role", async (req, res) => {
  try {
    const input = userRoleSchema.parse(req.body);
    const user = await prisma.user.findUnique({ where: { id: req.params.id } });
    if (!user) {
      res.status(404).json({ ok: false, error: "User not found" });
      return;
    }

    const updated = await prisma.user.update({ where: { id: user.id }, data: { role: input.role } });
    res.json({ ok: true, data: updated });
  } catch (error: any) {
    res.status(400).json({ ok: false, error: error?.message || "Invalid request" });
  }
});

adminRouter.get("/posts", async (_req, res) => {
  const items = await prisma.post.findMany({
    include: {
      category: true,
      author: { select: { id: true, fullName: true } },
    },
    orderBy: { updatedAt: "desc" },
    take: 200,
  });
  res.json({ ok: true, data: items });
});

adminRouter.post("/posts", async (req, res) => {
  try {
    const input = postSchema.parse(req.body);
    const slug = input.slug ? slugify(input.slug) : slugify(input.title);
    const conflict = await prisma.post.findUnique({ where: { slug } });
    if (conflict) {
      res.status(409).json({ ok: false, error: "Post slug already exists" });
      return;
    }

    const adminId = req.auth?.sub;
    if (!adminId) {
      res.status(401).json({ ok: false, error: "Unauthorized" });
      return;
    }

    const created = await prisma.post.create({
      data: {
        slug,
        title: input.title,
        excerpt: input.excerpt || null,
        content: input.content,
        coverImage: input.coverImage || null,
        categoryId: input.categoryId || null,
        published: input.published ?? false,
        authorId: adminId,
      },
      include: {
        category: true,
        author: { select: { id: true, fullName: true } },
      },
    });

    res.status(201).json({ ok: true, data: created });
  } catch (error: any) {
    res.status(400).json({ ok: false, error: error?.message || "Invalid request" });
  }
});

adminRouter.patch("/posts/:id", async (req, res) => {
  try {
    const input = postSchema.partial().parse(req.body);
    const current = await prisma.post.findUnique({ where: { id: req.params.id } });
    if (!current) {
      res.status(404).json({ ok: false, error: "Post not found" });
      return;
    }

    const nextSlug = input.slug ? slugify(input.slug) : undefined;
    if (nextSlug && nextSlug !== current.slug) {
      const conflict = await prisma.post.findUnique({ where: { slug: nextSlug } });
      if (conflict) {
        res.status(409).json({ ok: false, error: "Post slug already exists" });
        return;
      }
    }

    const updated = await prisma.post.update({
      where: { id: current.id },
      data: {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.excerpt !== undefined ? { excerpt: input.excerpt } : {}),
        ...(input.content !== undefined ? { content: input.content } : {}),
        ...(input.coverImage !== undefined ? { coverImage: input.coverImage } : {}),
        ...(input.categoryId !== undefined ? { categoryId: input.categoryId || null } : {}),
        ...(input.published !== undefined ? { published: input.published } : {}),
        ...(nextSlug ? { slug: nextSlug } : {}),
      },
      include: {
        category: true,
        author: { select: { id: true, fullName: true } },
      },
    });

    res.json({ ok: true, data: updated });
  } catch (error: any) {
    res.status(400).json({ ok: false, error: error?.message || "Invalid request" });
  }
});

adminRouter.delete("/posts/:id", async (req, res) => {
  const post = await prisma.post.findUnique({ where: { id: req.params.id } });
  if (!post) {
    res.status(404).json({ ok: false, error: "Post not found" });
    return;
  }

  await prisma.post.delete({ where: { id: post.id } });
  res.json({ ok: true });
});

adminRouter.get("/faqs", async (_req, res) => {
  const items = await prisma.fAQ.findMany({ orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] });
  res.json({ ok: true, data: items });
});

adminRouter.post("/faqs", async (req, res) => {
  try {
    const input = faqSchema.parse(req.body);
    const created = await prisma.fAQ.create({
      data: {
        question: input.question,
        answer: input.answer,
        isPublic: input.isPublic ?? true,
        sortOrder: input.sortOrder ?? 0,
      },
    });
    res.status(201).json({ ok: true, data: created });
  } catch (error: any) {
    res.status(400).json({ ok: false, error: error?.message || "Invalid request" });
  }
});

adminRouter.patch("/faqs/:id", async (req, res) => {
  try {
    const input = faqSchema.partial().parse(req.body);
    const existing = await prisma.fAQ.findUnique({ where: { id: req.params.id } });
    if (!existing) {
      res.status(404).json({ ok: false, error: "FAQ not found" });
      return;
    }

    const updated = await prisma.fAQ.update({
      where: { id: existing.id },
      data: {
        ...(input.question !== undefined ? { question: input.question } : {}),
        ...(input.answer !== undefined ? { answer: input.answer } : {}),
        ...(input.isPublic !== undefined ? { isPublic: input.isPublic } : {}),
        ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
      },
    });

    res.json({ ok: true, data: updated });
  } catch (error: any) {
    res.status(400).json({ ok: false, error: error?.message || "Invalid request" });
  }
});

adminRouter.delete("/faqs/:id", async (req, res) => {
  const existing = await prisma.fAQ.findUnique({ where: { id: req.params.id } });
  if (!existing) {
    res.status(404).json({ ok: false, error: "FAQ not found" });
    return;
  }

  await prisma.fAQ.delete({ where: { id: existing.id } });
  res.json({ ok: true });
});

adminRouter.get("/contacts", async (_req, res) => {
  const items = await prisma.contactTicket.findMany({
    include: {
      replies: {
        include: {
          admin: { select: { id: true, fullName: true, email: true } },
        },
        orderBy: { createdAt: "asc" },
      },
    },
    orderBy: { createdAt: "desc" },
    take: 300,
  });

  res.json({ ok: true, data: items });
});

adminRouter.post("/contacts/:id/reply", async (req, res) => {
  try {
    const input = replySchema.parse(req.body);
    const adminId = req.auth?.sub;
    if (!adminId) {
      res.status(401).json({ ok: false, error: "Unauthorized" });
      return;
    }

    const ticket = await prisma.contactTicket.findUnique({ where: { id: req.params.id } });
    if (!ticket) {
      res.status(404).json({ ok: false, error: "Contact ticket not found" });
      return;
    }

    const data = await prisma.$transaction(async (tx: any) => {
      const reply = await tx.contactReply.create({
        data: {
          ticketId: ticket.id,
          adminId,
          message: input.message.trim(),
        },
        include: {
          admin: { select: { id: true, fullName: true, email: true } },
        },
      });

      await tx.contactTicket.update({ where: { id: ticket.id }, data: { status: "replied" } });
      return reply;
    });

    res.status(201).json({ ok: true, data });
  } catch (error: any) {
    res.status(400).json({ ok: false, error: error?.message || "Invalid request" });
  }
});

adminRouter.get("/knowledge", async (_req, res) => {
  const items = await prisma.chatbotKnowledge.findMany({ orderBy: { updatedAt: "desc" } });
  res.json({ ok: true, data: items });
});

adminRouter.post("/knowledge", async (req, res) => {
  try {
    const input = knowledgeSchema.parse(req.body);
    const existing = await prisma.chatbotKnowledge.findUnique({ where: { key: input.key } });
    if (existing) {
      res.status(409).json({ ok: false, error: "Knowledge key already exists" });
      return;
    }

    const created = await prisma.chatbotKnowledge.create({
      data: {
        key: input.key,
        title: input.title,
        content: input.content,
        category: input.category || null,
        isPublic: input.isPublic ?? true,
      },
    });

    res.status(201).json({ ok: true, data: created });
  } catch (error: any) {
    res.status(400).json({ ok: false, error: error?.message || "Invalid request" });
  }
});

adminRouter.patch("/knowledge/:id", async (req, res) => {
  try {
    const input = knowledgeSchema.partial().parse(req.body);
    const existing = await prisma.chatbotKnowledge.findUnique({ where: { id: req.params.id } });
    if (!existing) {
      res.status(404).json({ ok: false, error: "Knowledge entry not found" });
      return;
    }

    const updated = await prisma.chatbotKnowledge.update({
      where: { id: existing.id },
      data: {
        ...(input.key !== undefined ? { key: input.key } : {}),
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.content !== undefined ? { content: input.content } : {}),
        ...(input.category !== undefined ? { category: input.category || null } : {}),
        ...(input.isPublic !== undefined ? { isPublic: input.isPublic } : {}),
      },
    });

    res.json({ ok: true, data: updated });
  } catch (error: any) {
    res.status(400).json({ ok: false, error: error?.message || "Invalid request" });
  }
});

adminRouter.delete("/knowledge/:id", async (req, res) => {
  const existing = await prisma.chatbotKnowledge.findUnique({ where: { id: req.params.id } });
  if (!existing) {
    res.status(404).json({ ok: false, error: "Knowledge entry not found" });
    return;
  }

  await prisma.chatbotKnowledge.delete({ where: { id: existing.id } });
  res.json({ ok: true });
});

adminRouter.get("/theme-presets", (_req, res) => {
  res.json({
    ok: true,
    data: [
      { key: "luxury_editorial", label: "Luxury Editorial", description: "Premium editorial brand look" },
      { key: "street_neon", label: "Street Neon", description: "Bold contrast with kinetic highlights" },
      { key: "minimal_sand", label: "Minimal Sand", description: "Clean mono surfaces with warm accents" },
    ],
  });
});

adminRouter.get("/settings/theme", async (_req, res) => {
  const setting = await prisma.storeSetting.findUnique({ where: { key: "theme_key" } });
  res.json({ ok: true, data: { themeKey: setting?.value || "luxury_editorial" } });
});

adminRouter.put("/settings/theme", async (req, res) => {
  try {
    const input = themeSchema.parse(req.body);
    const saved = await prisma.storeSetting.upsert({
      where: { key: "theme_key" },
      update: { value: input.themeKey },
      create: { key: "theme_key", value: input.themeKey },
    });

    res.json({ ok: true, data: { themeKey: saved.value } });
  } catch (error: any) {
    res.status(400).json({ ok: false, error: error?.message || "Invalid request" });
  }
});
