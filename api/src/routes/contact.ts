import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma";

export const contactRouter = Router();

const schema = z.object({
  name: z.string().min(2).max(120),
  email: z.string().email(),
  message: z.string().min(10).max(2000),
});

contactRouter.post("/", async (req, res) => {
  try {
    const input = schema.parse(req.body);
    const ticket = await prisma.contactTicket.create({
      data: {
        name: input.name.trim(),
        email: input.email.trim().toLowerCase(),
        message: input.message.trim(),
      },
    });
    res.status(201).json({ ok: true, data: ticket });
  } catch (error: any) {
    res.status(400).json({ ok: false, error: error?.message || "Invalid request" });
  }
});
