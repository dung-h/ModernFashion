import { Router } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma";
import {
  hashOpaqueToken,
  hashPassword,
  signAccessToken,
  signRefreshToken,
  verifyPassword,
  verifyToken,
} from "../lib/auth";
import { normalizeEmail } from "../lib/helpers";
import { requireAuth } from "../middleware/auth";

export const authRouter = Router();

const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8).max(72),
  fullName: z.string().min(2).max(120),
  phone: z.string().min(6).max(30).optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const refreshSchema = z.object({
  refreshToken: z.string().min(10),
});

const logoutSchema = z.object({
  refreshToken: z.string().min(10),
});

function toAuthResponse(user: { id: string; email: string; fullName: string; role: "customer" | "admin" }) {
  const payload = {
    sub: user.id,
    email: user.email,
    role: user.role,
  } as const;

  return {
    accessToken: signAccessToken(payload),
    refreshToken: signRefreshToken(payload),
    user: {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
    },
  };
}

authRouter.post("/register", async (req, res) => {
  try {
    const input = registerSchema.parse(req.body);
    const email = normalizeEmail(input.email);

    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      res.status(409).json({ ok: false, error: "Email already exists" });
      return;
    }

    const user = await prisma.user.create({
      data: {
        email,
        fullName: input.fullName.trim(),
        phone: input.phone?.trim() || null,
        role: "customer",
        passwordHash: await hashPassword(input.password),
      },
      select: { id: true, email: true, fullName: true, role: true },
    });

    await prisma.cart.create({ data: { userId: user.id } });

    const auth = toAuthResponse(user);
    await prisma.session.create({
      data: {
        userId: user.id,
        refreshToken: hashOpaqueToken(auth.refreshToken),
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      },
    });

    res.status(201).json({ ok: true, data: auth });
  } catch (error: any) {
    res.status(400).json({ ok: false, error: error?.message || "Invalid request" });
  }
});

authRouter.post("/login", async (req, res) => {
  try {
    const input = loginSchema.parse(req.body);
    const email = normalizeEmail(input.email);

    const user = await prisma.user.findUnique({ where: { email } });
    if (!user || !(await verifyPassword(input.password, user.passwordHash))) {
      res.status(401).json({ ok: false, error: "Invalid credentials" });
      return;
    }

    const auth = toAuthResponse({ id: user.id, email: user.email, fullName: user.fullName, role: user.role });
    await prisma.session.create({
      data: {
        userId: user.id,
        refreshToken: hashOpaqueToken(auth.refreshToken),
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      },
    });

    res.json({ ok: true, data: auth });
  } catch (error: any) {
    res.status(400).json({ ok: false, error: error?.message || "Invalid request" });
  }
});

authRouter.post("/refresh", async (req, res) => {
  try {
    const input = refreshSchema.parse(req.body);
    const hashedToken = hashOpaqueToken(input.refreshToken);

    // Backward compatible fallback for legacy plain-token rows.
    let session = await prisma.session.findUnique({
      where: { refreshToken: hashedToken },
      include: { user: true },
    });
    if (!session) {
      session = await prisma.session.findUnique({
        where: { refreshToken: input.refreshToken },
        include: { user: true },
      });
    }
    if (!session) {
      res.status(401).json({ ok: false, error: "Invalid refresh token" });
      return;
    }

    if (session.expiresAt.getTime() < Date.now()) {
      await prisma.session.delete({ where: { id: session.id } });
      res.status(401).json({ ok: false, error: "Refresh token expired" });
      return;
    }

    let decoded;
    try {
      decoded = verifyToken(input.refreshToken);
    } catch {
      await prisma.session.delete({ where: { id: session.id } });
      res.status(401).json({ ok: false, error: "Refresh token invalid" });
      return;
    }

    if (decoded.sub !== session.userId) {
      res.status(401).json({ ok: false, error: "Refresh token mismatch" });
      return;
    }

    const auth = toAuthResponse({
      id: session.user.id,
      email: session.user.email,
      fullName: session.user.fullName,
      role: session.user.role,
    });

    await prisma.$transaction([
      prisma.session.delete({ where: { id: session.id } }),
      prisma.session.create({
        data: {
          userId: session.user.id,
          refreshToken: hashOpaqueToken(auth.refreshToken),
          expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        },
      }),
    ]);

    res.json({ ok: true, data: auth });
  } catch (error: any) {
    res.status(400).json({ ok: false, error: error?.message || "Invalid request" });
  }
});

authRouter.post("/logout", async (req, res) => {
  try {
    const input = logoutSchema.parse(req.body);
    const hashedToken = hashOpaqueToken(input.refreshToken);
    await prisma.session.deleteMany({
      where: {
        OR: [{ refreshToken: hashedToken }, { refreshToken: input.refreshToken }],
      },
    });
    res.json({ ok: true });
  } catch (error: any) {
    res.status(400).json({ ok: false, error: error?.message || "Invalid request" });
  }
});

authRouter.get("/me", requireAuth, async (req, res) => {
  const userId = req.auth?.sub;
  if (!userId) {
    res.status(401).json({ ok: false, error: "Unauthorized" });
    return;
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      fullName: true,
      phone: true,
      role: true,
      createdAt: true,
    },
  });

  if (!user) {
    res.status(404).json({ ok: false, error: "User not found" });
    return;
  }

  res.json({ ok: true, data: user });
});
