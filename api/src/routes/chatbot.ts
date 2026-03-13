import { Router } from "express";
import { z } from "zod";
import { callOpenClaw } from "../lib/openclaw";

export const chatbotRouter = Router();

const schema = z.object({
  userId: z.string().min(1),
  message: z.string().optional(),
  actionPayload: z.string().optional(),
  profile: z
    .object({
      name: z.string().optional(),
      phone: z.string().optional(),
      address: z.string().optional(),
    })
    .optional(),
  clientContext: z
    .object({
      sourceMessageId: z.string().optional(),
      locale: z.string().optional(),
    })
    .optional(),
});

chatbotRouter.post("/", async (req, res) => {
  try {
    const payload = schema.parse(req.body);
    const hasMessage = (payload.message || "").trim().length > 0;
    const hasAction = (payload.actionPayload || "").trim().length > 0;
    if (!hasMessage && !hasAction) {
      res.status(400).json({ ok: false, error: "message or actionPayload is required" });
      return;
    }

    const response = await callOpenClaw({
      ...payload,
      correlationId: req.correlationId,
    });
    res.json(response);
  } catch (error: any) {
    const status = error?.response?.status || 500;
    const body = error?.response?.data;
    res.status(status).json({
      ok: false,
      error: body?.error || error?.message || "Chatbot request failed",
      detail: body || null,
      correlationId: req.correlationId || null,
    });
  }
});
