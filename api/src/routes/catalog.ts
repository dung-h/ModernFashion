import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import { getTryOnGarmentProfile } from "../lib/tryOnCatalog";

export const catalogRouter = Router();

catalogRouter.use((req, res, next) => {
  if (req.method === "GET") {
    // Short cache for public catalog reads to reduce API pressure.
    res.setHeader("Cache-Control", "public, max-age=60, s-maxage=120");
  }
  next();
});

const listSchema = z.object({
  q: z.string().optional(),
  category: z.string().optional(),
  sort: z.enum(["newest", "price_asc", "price_desc", "featured"]).default("newest"),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(12),
});

function toProductCard(item: any) {
  return {
    id: item.id,
    slug: item.slug,
    name: item.name,
    priceVnd: item.priceVnd,
    compareAtVnd: item.compareAtVnd,
    category: {
      slug: item.category.slug,
      name: item.category.name,
    },
    imageUrl: item.media?.[0]?.url || null,
    featured: item.featured,
    tryOn: getTryOnGarmentProfile(item),
  };
}

function toLookbookProduct(item: any) {
  return {
    id: item.id,
    slug: item.slug,
    name: item.name,
    priceVnd: item.priceVnd,
    compareAtVnd: item.compareAtVnd,
    category: {
      slug: item.category.slug,
      name: item.category.name,
    },
    imageUrl: item.media?.[0]?.url || null,
    featured: item.featured,
    tryOn: getTryOnGarmentProfile(item),
  };
}

catalogRouter.get("/products", async (req, res) => {
  try {
    const q = listSchema.parse(req.query);
    const skip = (q.page - 1) * q.limit;

    const where: any = {
      isActive: true,
      ...(q.q
        ? {
            OR: [
              { name: { contains: q.q, mode: "insensitive" } },
              { description: { contains: q.q, mode: "insensitive" } },
            ],
          }
        : {}),
      ...(q.category
        ? {
            category: {
              OR: [{ slug: q.category }, { name: { equals: q.category, mode: "insensitive" } }],
            },
          }
        : {}),
    };

    let orderBy: any = { createdAt: "desc" };
    if (q.sort === "price_asc") orderBy = { priceVnd: "asc" };
    if (q.sort === "price_desc") orderBy = { priceVnd: "desc" };
    if (q.sort === "featured") orderBy = [{ featured: "desc" }, { createdAt: "desc" }];

    const [items, total] = await Promise.all([
      prisma.product.findMany({
        where,
        include: {
          category: true,
          media: {
            orderBy: [{ sourceType: "desc" }, { createdAt: "desc" }, { sortOrder: "asc" }],
            take: 1,
          },
        },
        orderBy,
        skip,
        take: q.limit,
      }),
      prisma.product.count({ where }),
    ]);

    res.json({
      ok: true,
      data: {
        items: items.map(toProductCard),
        pagination: {
          page: q.page,
          limit: q.limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / q.limit)),
        },
      },
    });
  } catch (error: any) {
    res.status(400).json({ ok: false, error: error?.message || "Invalid request" });
  }
});

catalogRouter.get("/products/:slug", async (req, res) => {
  const slug = req.params.slug;

  const product = await prisma.product.findUnique({
    where: { slug },
    include: {
      category: true,
      media: {
        orderBy: [{ sourceType: "desc" }, { createdAt: "desc" }, { sortOrder: "asc" }],
      },
      variants: {
        include: {
          inventory: true,
        },
        orderBy: [{ size: "asc" }, { color: "asc" }],
      },
    },
  });

  if (!product || !product.isActive) {
    res.status(404).json({ ok: false, error: "Product not found" });
    return;
  }

  res.json({ ok: true, data: { ...product, tryOn: getTryOnGarmentProfile(product) } });
});

catalogRouter.get("/categories", async (_req, res) => {
  const categories = await prisma.category.findMany({
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
    include: {
      _count: {
        select: { products: true },
      },
    },
  });
  res.json({ ok: true, data: categories });
});

catalogRouter.get("/posts", async (req, res) => {
  const page = Math.max(1, Number(req.query.page || 1));
  const limit = Math.min(20, Math.max(1, Number(req.query.limit || 10)));
  const skip = (page - 1) * limit;

  const [items, total] = await Promise.all([
    prisma.post.findMany({
      where: { published: true },
      include: {
        category: true,
        author: { select: { id: true, fullName: true } },
      },
      orderBy: { createdAt: "desc" },
      skip,
      take: limit,
    }),
    prisma.post.count({ where: { published: true } }),
  ]);

  res.json({
    ok: true,
    data: {
      items,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    },
  });
});

catalogRouter.get("/posts/:slug", async (req, res) => {
  const post = await prisma.post.findUnique({
    where: { slug: req.params.slug },
    include: {
      category: true,
      author: { select: { id: true, fullName: true } },
      comments: {
        where: { approved: true },
        include: { user: { select: { id: true, fullName: true } } },
        orderBy: { createdAt: "desc" },
      },
    },
  });

  if (!post || !post.published) {
    res.status(404).json({ ok: false, error: "Post not found" });
    return;
  }

  res.json({ ok: true, data: post });
});

catalogRouter.get("/faqs", async (_req, res) => {
  const items = await prisma.fAQ.findMany({
    where: { isPublic: true },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });
  res.json({ ok: true, data: items });
});

catalogRouter.get("/theme", async (_req, res) => {
  const setting = await prisma.storeSetting.findUnique({ where: { key: "theme_key" } });
  res.json({ ok: true, data: { themeKey: setting?.value || "luxury_editorial" } });
});

catalogRouter.get("/lookbooks", async (_req, res) => {
  const rows = await prisma.lookbook.findMany({
    where: { published: true },
    include: {
      items: {
        orderBy: [{ sortOrder: "asc" }],
        take: 6,
        include: {
          product: {
            include: {
              category: true,
              media: {
                orderBy: [{ sourceType: "desc" }, { createdAt: "desc" }, { sortOrder: "asc" }],
                take: 1,
              },
            },
          },
        },
      },
    },
    orderBy: [{ updatedAt: "desc" }],
  });

  const data = rows.map((row) => ({
    id: row.id,
    slug: row.slug,
    title: row.title,
    description: row.description,
    coverImage: row.coverImage,
    itemCount: row.items.length,
    items: row.items.map((item) => toLookbookProduct(item.product)),
  }));

  res.json({ ok: true, data });
});

catalogRouter.get("/lookbooks/:slug", async (req, res) => {
  const row = await prisma.lookbook.findUnique({
    where: { slug: req.params.slug },
    include: {
      items: {
        orderBy: [{ sortOrder: "asc" }],
        include: {
          product: {
            include: {
              category: true,
              media: {
                orderBy: [{ sourceType: "desc" }, { createdAt: "desc" }, { sortOrder: "asc" }],
                take: 1,
              },
            },
          },
        },
      },
    },
  });

  if (!row || !row.published) {
    res.status(404).json({ ok: false, error: "Lookbook not found" });
    return;
  }

  const data = {
    id: row.id,
    slug: row.slug,
    title: row.title,
    description: row.description,
    coverImage: row.coverImage,
    items: row.items
      .filter((item) => item.product?.isActive)
      .map((item) => ({
        ...toLookbookProduct(item.product),
        caption: item.caption,
        sortOrder: item.sortOrder,
      })),
  };

  res.json({ ok: true, data });
});
