import axios from "axios";
import { randomUUID } from "node:crypto";
import { appConfig } from "../config";

export type ChatbotRequest = {
  userId: string;
  message?: string;
  actionPayload?: string;
  correlationId?: string;
  profile?: {
    name?: string;
    phone?: string;
    address?: string;
  };
  clientContext?: {
    sourceMessageId?: string;
    locale?: string;
  };
};

export async function callOpenClaw(payload: ChatbotRequest): Promise<unknown> {
  const correlationId = payload.correlationId || randomUUID();
  const response = await axios.post(
    `${appConfig.openclawUrl.replace(/\/$/, "")}/chat`,
    {
      ...payload,
      channel: "modernfashion_web",
      correlationId,
    },
    {
      timeout: appConfig.openclawTimeoutMs,
      headers: {
        "Content-Type": "application/json",
        "x-correlation-id": correlationId,
      },
    },
  );

  return response.data;
}
