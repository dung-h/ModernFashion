import { Router } from "express";
import { prisma } from "../lib/prisma";
import { requireAuth } from "../middleware/auth";

export const orderRouter = Router();

orderRouter.get("/orders/:code", async (req, res) => {
  const order = await prisma.order.findUnique({
    where: { orderCode: req.params.code },
    include: {
      items: {
        include: {
          product: {
            include: {
              media: { orderBy: [{ sourceType: "desc" }, { createdAt: "desc" }, { sortOrder: "asc" }], take: 1 },
            },
          },
          variant: true,
        },
      },
      statusEvents: {
        orderBy: { createdAt: "desc" },
      },
      user: {
        select: { id: true, email: true, fullName: true },
      },
    },
  });

  if (!order) {
    res.status(404).json({ ok: false, error: "Order not found" });
    return;
  }

  const auth = req.auth;
  if (auth) {
    if (auth.role !== "admin" && auth.sub !== order.userId) {
      res.status(403).json({ ok: false, error: "Forbidden" });
      return;
    }
  } else {
    const phone = String(req.query.phone || "").trim();
    if (!phone || phone !== order.customerPhone) {
      res.status(401).json({ ok: false, error: "Phone verification required" });
      return;
    }
  }

  res.json({ ok: true, data: order });
});

orderRouter.get("/me/orders", requireAuth, async (req, res) => {
  const userId = req.auth?.sub;
  if (!userId) {
    res.status(401).json({ ok: false, error: "Unauthorized" });
    return;
  }

  const items = await prisma.order.findMany({
    where: { userId },
    include: {
      items: {
        take: 3,
        include: {
          product: {
            include: {
              media: { orderBy: [{ sourceType: "desc" }, { createdAt: "desc" }, { sortOrder: "asc" }], take: 1 },
            },
          },
        },
      },
      statusEvents: {
        orderBy: { createdAt: "desc" },
        take: 1,
      },
    },
    orderBy: { createdAt: "desc" },
  });

  res.json({ ok: true, data: items });
});
