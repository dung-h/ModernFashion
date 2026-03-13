import { Router } from "express";
import { appConfig } from "../config";
import { requireAdmin, requireAuth } from "../middleware/auth";
import { createRateLimiter } from "../middleware/rateLimit";
import { authRouter } from "./auth";
import { catalogRouter } from "./catalog";
import { cartRouter } from "./cart";
import { checkoutRouter } from "./checkout";
import { orderRouter } from "./orders";
import { adminRouter } from "./admin";
import { contactRouter } from "./contact";
import { botBridgeRouter } from "./botBridge";
import { chatbotRouter } from "./chatbot";
import { tryOnRouter } from "./tryon";
import { imageGenRouter } from "./imageGen";
import { paymentRouter } from "./payments";

export const apiRouter = Router();

function requestIpKey(req: { ip?: string; socket?: { remoteAddress?: string } }): string {
  return req.ip || req.socket?.remoteAddress || "unknown";
}

const authRateLimit = createRateLimiter({
  name: "auth",
  windowSec: appConfig.rateLimitAuthWindowSec,
  max: appConfig.rateLimitAuthMax,
  key: (req) => requestIpKey(req),
});

const checkoutRateLimit = createRateLimiter({
  name: "checkout",
  windowSec: appConfig.rateLimitCheckoutWindowSec,
  max: appConfig.rateLimitCheckoutMax,
  key: (req) => req.auth?.sub || requestIpKey(req),
});

const contactRateLimit = createRateLimiter({
  name: "contact",
  windowSec: appConfig.rateLimitContactWindowSec,
  max: appConfig.rateLimitContactMax,
  key: (req) => requestIpKey(req),
});

const chatbotRateLimit = createRateLimiter({
  name: "chatbot",
  windowSec: appConfig.rateLimitChatbotWindowSec,
  max: appConfig.rateLimitChatbotMax,
  key: (req) => {
    const maybeUserId = typeof req.body?.userId === "string" ? req.body.userId.trim() : "";
    return maybeUserId || req.auth?.sub || requestIpKey(req);
  },
});

const tryOnWriteRateLimit = createRateLimiter({
  name: "tryon-write",
  windowSec: appConfig.rateLimitTryOnWindowSec,
  max: appConfig.rateLimitTryOnMax,
  key: (req) => req.auth?.sub || req.header("x-tryon-guest-token") || requestIpKey(req),
  skip: (req) => req.method === "GET",
});

const tryOnReadRateLimit = createRateLimiter({
  name: "tryon-read",
  windowSec: appConfig.rateLimitTryOnReadWindowSec,
  max: appConfig.rateLimitTryOnReadMax,
  key: (req) => req.auth?.sub || req.header("x-tryon-guest-token") || requestIpKey(req),
  skip: (req) => req.method !== "GET",
});

apiRouter.use("/auth", authRateLimit, authRouter);
apiRouter.use("/", catalogRouter);
apiRouter.use("/cart", requireAuth, cartRouter);
apiRouter.use("/checkout", checkoutRateLimit, requireAuth, checkoutRouter);
apiRouter.use("/", orderRouter);
apiRouter.use("/contact", contactRateLimit, contactRouter);
apiRouter.use("/chatbot", chatbotRateLimit, chatbotRouter);
apiRouter.use("/payments", checkoutRateLimit, paymentRouter);
apiRouter.use("/bot", botBridgeRouter);
apiRouter.use("/tryon", tryOnWriteRateLimit, tryOnReadRateLimit, tryOnRouter);
apiRouter.use("/admin", requireAuth, requireAdmin, adminRouter);
apiRouter.use("/admin/image-gen", requireAuth, requireAdmin, imageGenRouter);
