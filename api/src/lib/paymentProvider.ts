import { createHmac, timingSafeEqual } from "node:crypto";
import { randomUUID } from "node:crypto";
import { appConfig } from "../config";

export type PaymentSession = {
  provider: "mock";
  providerRef: string;
  checkoutUrl: string;
};

export function createPaymentSession(order: { orderCode: string; totalVnd: number }): PaymentSession | null {
  if (appConfig.paymentProvider === "off") {
    return null;
  }

  const providerRef = `mockpay_${order.orderCode}_${randomUUID().slice(0, 8)}`;
  const checkoutUrl = `${appConfig.paymentWebBaseUrl}/pay/mock?providerRef=${encodeURIComponent(providerRef)}`;

  return {
    provider: "mock",
    providerRef,
    checkoutUrl,
  };
}

export function signMockPaymentPayload(payload: { providerRef: string; success: boolean }): string {
  const message = `${payload.providerRef}:${payload.success ? "1" : "0"}`;
  return createHmac("sha256", appConfig.paymentWebhookSecret).update(message).digest("hex");
}

export function verifyMockPaymentSignature(payload: {
  providerRef: string;
  success: boolean;
  signature: string;
}): boolean {
  const expected = signMockPaymentPayload({
    providerRef: payload.providerRef,
    success: payload.success,
  });

  try {
    return timingSafeEqual(Buffer.from(expected), Buffer.from(payload.signature));
  } catch {
    return false;
  }
}
