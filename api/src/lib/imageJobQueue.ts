import { createHash } from "node:crypto";
import { appConfig } from "../config";
import { prisma } from "./prisma";

export type ImageJobOptions = {
  width?: number;
  height?: number;
  style?: string;
  altText?: string;
};

export type EnqueueImageJobInput = {
  productId: string;
  prompt: string;
  provider: string;
  options?: ImageJobOptions;
  maxAttempts?: number;
  force?: boolean;
};

export async function enqueueImageGenerationJob(input: EnqueueImageJobInput): Promise<{
  reused: boolean;
  job: any;
}> {
  const prompt = normalizePrompt(input.prompt);
  const options = normalizeOptions(input.options || {});
  const maxAttempts = Math.max(1, Math.min(10, input.maxAttempts || appConfig.imageGenWorkerMaxAttempts));
  const dedupeKey = buildDedupeKey({
    productId: input.productId,
    prompt,
    provider: input.provider,
    modelId: appConfig.gradientModelId,
    options,
  });

  const existing = await prisma.imageGenerationJob.findUnique({ where: { dedupeKey } });
  const now = new Date();

  if (existing) {
    if (!input.force && ["queued", "processing", "done"].includes(existing.status)) {
      return { reused: true, job: existing };
    }

    const reset = await prisma.imageGenerationJob.update({
      where: { id: existing.id },
      data: {
        prompt,
        provider: input.provider,
        optionsJson: JSON.stringify(options),
        maxAttempts,
        status: "queued",
        lastError: null,
        nextRunAt: now,
        startedAt: null,
        finishedAt: null,
        resultMediaId: null,
        attemptCount: 0,
      },
    });
    return { reused: false, job: reset };
  }

  const created = await prisma.imageGenerationJob.create({
    data: {
      productId: input.productId,
      prompt,
      provider: input.provider,
      optionsJson: JSON.stringify(options),
      maxAttempts,
      dedupeKey,
      status: "queued",
      nextRunAt: now,
    },
  });

  return { reused: false, job: created };
}

export function parseImageJobOptions(optionsJson: string | null | undefined): ImageJobOptions {
  if (!optionsJson) {
    return {};
  }
  try {
    const raw = JSON.parse(optionsJson);
    return normalizeOptions(raw as ImageJobOptions);
  } catch {
    return {};
  }
}

function normalizePrompt(input: string): string {
  return input.replace(/\s+/g, " ").trim();
}

function normalizeOptions(input: ImageJobOptions): ImageJobOptions {
  return {
    width: input.width && Number.isFinite(input.width) ? Math.max(256, Math.min(2048, input.width)) : undefined,
    height: input.height && Number.isFinite(input.height) ? Math.max(256, Math.min(2048, input.height)) : undefined,
    style: input.style?.trim() || undefined,
    altText: input.altText?.trim() || undefined,
  };
}

function buildDedupeKey(payload: {
  productId: string;
  prompt: string;
  provider: string;
  modelId: string;
  options: ImageJobOptions;
}): string {
  const stable = JSON.stringify(payload);
  return createHash("sha256").update(stable).digest("hex");
}
