import { Router } from "express";
import { z } from "zod";
import { createPaymentSession, verifyMockPaymentSignature } from "../lib/paymentProvider";
import { prisma } from "../lib/prisma";
import { requireAuth } from "../middleware/auth";

export const paymentRouter = Router();

const createSessionSchema = z.object({
  orderCode: z.string().min(6),
});

const mockConfirmSchema = z.object({
  providerRef: z.string().min(6),
  success: z.boolean(),
});

const webhookSchema = z.object({
  providerRef: z.string().min(6),
  success: z.boolean(),
  signature: z.string().min(32),
});

async function markPaymentResult(params: {
  providerRef: string;
  success: boolean;
  payloadJson: string;
}) {
  return prisma.$transaction(async (tx: any) => {
    const attempt = await tx.paymentAttempt.findUnique({
      where: { providerRef: params.providerRef },
      include: {
        order: true,
      },
    });

    if (!attempt) {
      return { updated: false, reason: "attempt_not_found" } as const;
    }

    if (attempt.status === "paid" || attempt.status === "failed") {
      return { updated: true, reason: "already_finalized", orderCode: attempt.order.orderCode } as const;
    }

    const now = new Date();
    if (params.success) {
      await tx.paymentAttempt.update({
        where: { id: attempt.id },
        data: {
          status: "paid",
          webhookPayload: params.payloadJson,
          completedAt: now,
        },
      });

      const nextOrderStatus = attempt.order.status === "pending" || attempt.order.status === "confirmed" ? "paid" : attempt.order.status;
      await tx.order.update({
        where: { id: attempt.order.id },
        data: {
          paymentStatus: "paid",
          paidAt: now,
          paymentRef: params.providerRef,
          status: nextOrderStatus,
        },
      });

      if (nextOrderStatus !== attempt.order.status) {
        await tx.orderStatusEvent.create({
          data: {
            orderId: attempt.order.id,
            from: attempt.order.status,
            to: nextOrderStatus,
            note: "Payment confirmed",
          },
        });
      }

      return { updated: true, reason: "paid", orderCode: attempt.order.orderCode } as const;
    }

    await tx.paymentAttempt.update({
      where: { id: attempt.id },
      data: {
        status: "failed",
        webhookPayload: params.payloadJson,
        failedAt: now,
      },
    });
    await tx.order.update({
      where: { id: attempt.order.id },
      data: {
        paymentStatus: "failed",
      },
    });

    return { updated: true, reason: "failed", orderCode: attempt.order.orderCode } as const;
  });
}

paymentRouter.post("/create", requireAuth, async (req, res) => {
  const userId = req.auth?.sub;
  if (!userId) {
    res.status(401).json({ ok: false, error: "Unauthorized" });
    return;
  }

  try {
    const input = createSessionSchema.parse(req.body);
    const order = await prisma.order.findUnique({
      where: { orderCode: input.orderCode },
    });

    if (!order || order.userId !== userId) {
      res.status(404).json({ ok: false, error: "Order not found" });
      return;
    }
    if (order.status === "cancelled") {
      res.status(409).json({ ok: false, error: "Order is cancelled" });
      return;
    }
    if (order.paymentStatus === "paid") {
      res.status(409).json({ ok: false, error: "Order already paid" });
      return;
    }
    if (order.paymentMethod === "cod") {
      res.status(409).json({ ok: false, error: "COD does not require online payment" });
      return;
    }

    const session = createPaymentSession({
      orderCode: order.orderCode,
      totalVnd: order.totalVnd,
    });

    if (!session) {
      res.status(503).json({ ok: false, error: "Payment provider is not configured" });
      return;
    }

    await prisma.$transaction(async (tx: any) => {
      await tx.paymentAttempt.create({
        data: {
          orderId: order.id,
          provider: session.provider,
          providerRef: session.providerRef,
          amountVnd: order.totalVnd,
          status: "pending",
          checkoutUrl: session.checkoutUrl,
        },
      });

      await tx.order.update({
        where: { id: order.id },
        data: {
          paymentStatus: "pending",
          paymentRef: session.providerRef,
        },
      });
    });

    res.status(201).json({
      ok: true,
      data: {
        orderCode: order.orderCode,
        provider: session.provider,
        providerRef: session.providerRef,
        checkoutUrl: session.checkoutUrl,
      },
    });
  } catch (error: any) {
    res.status(400).json({ ok: false, error: error?.message || "Invalid request" });
  }
});

paymentRouter.post("/mock/confirm", requireAuth, async (req, res) => {
  const userId = req.auth?.sub;
  if (!userId) {
    res.status(401).json({ ok: false, error: "Unauthorized" });
    return;
  }

  try {
    const input = mockConfirmSchema.parse(req.body);
    const attempt = await prisma.paymentAttempt.findUnique({
      where: { providerRef: input.providerRef },
      include: { order: true },
    });

    if (!attempt || attempt.order.userId !== userId) {
      res.status(404).json({ ok: false, error: "Payment attempt not found" });
      return;
    }

    const result = await markPaymentResult({
      providerRef: input.providerRef,
      success: input.success,
      payloadJson: JSON.stringify({
        source: "mock_client_confirm",
        correlationId: req.correlationId || null,
        success: input.success,
      }),
    });

    res.json({ ok: true, data: result });
  } catch (error: any) {
    res.status(400).json({ ok: false, error: error?.message || "Invalid request" });
  }
});

paymentRouter.post("/webhook/mock", async (req, res) => {
  try {
    const input = webhookSchema.parse(req.body);
    if (!verifyMockPaymentSignature(input)) {
      res.status(401).json({ ok: false, error: "Invalid signature" });
      return;
    }

    const result = await markPaymentResult({
      providerRef: input.providerRef,
      success: input.success,
      payloadJson: JSON.stringify({
        source: "mock_webhook",
        correlationId: req.correlationId || null,
        success: input.success,
      }),
    });
    res.json({ ok: true, data: result });
  } catch (error: any) {
    res.status(400).json({ ok: false, error: error?.message || "Invalid request" });
  }
});
