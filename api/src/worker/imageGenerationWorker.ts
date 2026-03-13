import { appConfig } from "../config";
import { parseImageJobOptions } from "../lib/imageJobQueue";
import { getImageProvider } from "../lib/imageProvider";
import { prisma } from "../lib/prisma";

let stopping = false;

process.on("SIGINT", () => {
  stopping = true;
});
process.on("SIGTERM", () => {
  stopping = true;
});

async function main() {
  console.log("[image-worker] started", {
    pollMs: appConfig.imageGenWorkerPollMs,
    maxAttempts: appConfig.imageGenWorkerMaxAttempts,
    backoffBaseMs: appConfig.imageGenWorkerBackoffBaseMs,
    provider: appConfig.imageGenProvider,
    modelId: appConfig.gradientModelId,
  });

  while (!stopping) {
    const claimed = await claimNextJob();
    if (!claimed) {
      await sleep(appConfig.imageGenWorkerPollMs);
      continue;
    }

    await processJob(claimed);
  }

  await prisma.$disconnect();
  console.log("[image-worker] stopped");
}

async function claimNextJob(): Promise<any | null> {
  const now = new Date();
  const candidate = await prisma.imageGenerationJob.findFirst({
    where: {
      status: "queued",
      nextRunAt: { lte: now },
    },
    include: {
      product: {
        select: {
          id: true,
          name: true,
          slug: true,
        },
      },
    },
    orderBy: [{ nextRunAt: "asc" }, { createdAt: "asc" }],
  });

  if (!candidate) {
    return null;
  }

  const nextAttemptCount = candidate.attemptCount + 1;
  const claim = await prisma.imageGenerationJob.updateMany({
    where: {
      id: candidate.id,
      status: "queued",
    },
    data: {
      status: "processing",
      startedAt: now,
      finishedAt: null,
      lastError: null,
      attemptCount: nextAttemptCount,
    },
  });

  if (claim.count === 0) {
    return null;
  }

  return {
    ...candidate,
    attemptCount: nextAttemptCount,
  };
}

async function processJob(job: any): Promise<void> {
  const provider = getImageProvider();
  const options = parseImageJobOptions(job.optionsJson);

  try {
    if (!appConfig.imageGenEnabled) {
      throw new Error("Image generation disabled at runtime");
    }

    const result = await provider.generateFromPrompt(job.prompt, {
      width: options.width,
      height: options.height,
      style: options.style,
    });

    const maxSort = await prisma.productMedia.aggregate({
      where: { productId: job.productId },
      _max: { sortOrder: true },
    });

    const media = await prisma.productMedia.create({
      data: {
        productId: job.productId,
        sourceType: "generated",
        provider: provider.name,
        prompt: job.prompt,
        generationJobId: job.id,
        status: "ready",
        url: result.url,
        altText: options.altText || job.product.name,
        sortOrder: (maxSort._max.sortOrder ?? -1) + 1,
      },
    });

    await prisma.imageGenerationJob.update({
      where: { id: job.id },
      data: {
        status: "done",
        finishedAt: new Date(),
        resultMediaId: media.id,
        lastError: null,
      },
    });

    console.log("[image-worker] job done", {
      jobId: job.id,
      productId: job.productId,
      mediaId: media.id,
      provider: provider.name,
    });
  } catch (error: any) {
    const errorMessage = normalizeError(error);
    const hasRemaining = job.attemptCount < Math.max(1, job.maxAttempts || appConfig.imageGenWorkerMaxAttempts);

    if (hasRemaining) {
      const retryDelayMs = appConfig.imageGenWorkerBackoffBaseMs * Math.pow(2, Math.max(0, job.attemptCount - 1));
      const nextRunAt = new Date(Date.now() + retryDelayMs);
      await prisma.imageGenerationJob.update({
        where: { id: job.id },
        data: {
          status: "queued",
          nextRunAt,
          lastError: errorMessage,
          startedAt: null,
          finishedAt: null,
        },
      });

      console.warn("[image-worker] job retry scheduled", {
        jobId: job.id,
        attemptCount: job.attemptCount,
        maxAttempts: job.maxAttempts,
        retryDelayMs,
        error: errorMessage,
      });
      return;
    }

    await prisma.imageGenerationJob.update({
      where: { id: job.id },
      data: {
        status: "failed",
        finishedAt: new Date(),
        lastError: errorMessage,
      },
    });

    console.error("[image-worker] job failed", {
      jobId: job.id,
      attemptCount: job.attemptCount,
      maxAttempts: job.maxAttempts,
      error: errorMessage,
    });
  }
}

function normalizeError(error: any): string {
  const raw = error?.response?.data?.error ?? error?.response?.data ?? error?.message ?? "unknown_error";
  return typeof raw === "string" ? raw : JSON.stringify(raw);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

void main().catch(async (error) => {
  console.error("[image-worker] fatal", error);
  await prisma.$disconnect();
  process.exit(1);
});
