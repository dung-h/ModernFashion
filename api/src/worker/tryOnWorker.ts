import { appConfig } from "../config";
import { prisma } from "../lib/prisma";
import { resolveTryOnAssetPath } from "../lib/tryonAssets";
import { getTryOnProvider } from "../lib/tryOnProvider";
import { getTryOnGarmentProfile } from "../lib/tryOnCatalog";

let stopping = false;
const providerCircuit = {
  consecutiveProviderFailures: 0,
  openUntilMs: 0,
  lastError: "",
};

process.on("SIGINT", () => {
  stopping = true;
});
process.on("SIGTERM", () => {
  stopping = true;
});

async function main() {
  console.log("[tryon-worker] started", {
    pollMs: appConfig.tryOnWorkerPollMs,
    maxAttempts: appConfig.tryOnWorkerMaxAttempts,
    backoffBaseMs: appConfig.tryOnWorkerBackoffBaseMs,
    staleSec: appConfig.tryOnProcessingStaleSec,
    provider: appConfig.tryOnProvider,
  });

  await recoverStaleProcessingJobs();

  while (!stopping) {
    const circuitRemainingMs = providerCircuit.openUntilMs - Date.now();
    if (circuitRemainingMs > 0) {
      await sleep(Math.min(appConfig.tryOnWorkerPollMs, circuitRemainingMs));
      continue;
    }

    const claimed = await claimNextJob();
    if (!claimed) {
      await sleep(appConfig.tryOnWorkerPollMs);
      continue;
    }

    await processJob(claimed);
  }

  await prisma.$disconnect();
  console.log("[tryon-worker] stopped");
}

async function recoverStaleProcessingJobs(): Promise<void> {
  const staleBefore = new Date(Date.now() - appConfig.tryOnProcessingStaleSec * 1000);
  const recovered = await prisma.tryOnJob.updateMany({
    where: {
      status: "processing",
      startedAt: { lte: staleBefore },
    },
    data: {
      status: "queued",
      nextRunAt: new Date(),
      startedAt: null,
      errorMessage: "Recovered stale try-on job after worker restart",
    },
  });

  if (recovered.count > 0) {
    console.warn("[tryon-worker] recovered stale jobs", { count: recovered.count });
  }
}

async function claimNextJob() {
  const now = new Date();
  const candidate = await prisma.tryOnJob.findFirst({
    where: {
      status: "queued",
      nextRunAt: { lte: now },
    },
    include: {
      garment: {
        include: {
          category: {
            select: {
              slug: true,
              name: true,
            },
          },
          media: {
            where: { status: "ready" },
            // Prefer newest generated/curated product media over legacy placeholders.
            orderBy: [{ sourceType: "desc" }, { createdAt: "desc" }, { sortOrder: "asc" }],
            take: 6,
          },
        },
      },
      inputAsset: {
        select: {
          storageKey: true,
        },
      },
    },
    orderBy: [{ nextRunAt: "asc" }, { createdAt: "asc" }],
  });

  if (!candidate) {
    return null;
  }

  const nextAttemptCount = candidate.attemptCount + 1;
  const claim = await prisma.tryOnJob.updateMany({
    where: {
      id: candidate.id,
      status: "queued",
    },
    data: {
      status: "processing",
      attemptCount: nextAttemptCount,
      startedAt: now,
      finishedAt: null,
      errorMessage: null,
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

async function processJob(job: Awaited<ReturnType<typeof claimNextJob>> extends infer T ? Exclude<T, null> : never) {
  const provider = getTryOnProvider();
  const garmentProfile = getTryOnGarmentProfile(job.garment);

  try {
    let garmentAssetPath: string | undefined;
    if (job.garmentAssetId) {
      const garmentAsset = await prisma.tryOnInputAsset.findUnique({
        where: { id: job.garmentAssetId },
        select: { storageKey: true },
      });
      if (!garmentAsset?.storageKey) {
        throw new Error("Custom garment asset not found");
      }
      garmentAssetPath = resolveTryOnAssetPath(garmentAsset.storageKey);
    }

    const effectiveGarmentImageUrl =
      job.garmentImageUrl || garmentProfile.demoImageUrl || job.garment?.media?.[0]?.url || null;

    const effectiveGarment =
      job.garment
        ? {
            id: job.garment.id,
            name: job.garment.name,
            slug: job.garment.slug,
            categorySlug: job.garment.category?.slug || null,
            garmentType: garmentProfile.garmentType,
            promptFocus: garmentProfile.promptFocus,
          }
        : job.garmentLabel
          ? {
              id: `custom-${job.id}`,
              name: job.garmentLabel,
              slug: "custom-garment",
              categorySlug: null,
              garmentType: "upper_body" as const,
              promptFocus: [],
            }
          : null;

    const result = await provider.run({
      jobId: job.id,
      inputImageUrl: job.inputImageUrl,
      inputAssetPath: job.inputAsset?.storageKey ? resolveTryOnAssetPath(job.inputAsset.storageKey) : undefined,
      garmentAssetPath,
      garment: effectiveGarment,
      garmentImageUrl: effectiveGarmentImageUrl,
      sizeHint: job.sizeHint,
      poseMode: job.poseMode,
    });

    await prisma.tryOnJob.update({
      where: { id: job.id },
      data: {
        status: "done",
        resultPreviewUrl: result.previewUrl,
        providerName: provider.name,
        providerJobId: result.providerJobId || null,
        providerMetaJson: JSON.stringify(result.metadata),
        errorMessage: null,
        finishedAt: new Date(),
      },
    });
    providerCircuit.consecutiveProviderFailures = 0;
    providerCircuit.openUntilMs = 0;
    providerCircuit.lastError = "";

    console.log("[tryon-worker] job done", {
      jobId: job.id,
      provider: provider.name,
    });
  } catch (error: any) {
    const errorMessage = normalizeError(error);
    updateProviderCircuit(errorMessage);
    const retryable = isRetryableTryOnError(errorMessage);
    const defaultMaxAttempts = Math.max(1, job.maxAttempts || appConfig.tryOnWorkerMaxAttempts);
    const isSessionRefreshRetry = isSessionRefreshRetryableError(errorMessage);
    const allowedAttempts = isSessionRefreshRetry ? Math.min(defaultMaxAttempts, 2) : defaultMaxAttempts;
    const hasRemaining = retryable && job.attemptCount < allowedAttempts;

    if (hasRemaining) {
      const retryDelayMs = isSessionRefreshRetry
        ? 1500
        : appConfig.tryOnWorkerBackoffBaseMs * Math.pow(2, Math.max(0, job.attemptCount - 1));
      const circuitDelayMs = Math.max(0, providerCircuit.openUntilMs - Date.now());
      const finalRetryDelayMs = Math.max(retryDelayMs, circuitDelayMs);
      await prisma.tryOnJob.update({
        where: { id: job.id },
        data: {
          status: "queued",
          nextRunAt: new Date(Date.now() + finalRetryDelayMs),
          startedAt: null,
          finishedAt: null,
          errorMessage,
        },
      });

      console.warn("[tryon-worker] job retry scheduled", {
        jobId: job.id,
        provider: provider.name,
        attemptCount: job.attemptCount,
        maxAttempts: job.maxAttempts,
        allowedAttempts,
        retryDelayMs: finalRetryDelayMs,
        error: errorMessage,
      });
      return;
    }

    await prisma.tryOnJob.update({
      where: { id: job.id },
      data: {
        status: "failed",
        providerName: provider.name,
        errorMessage,
        finishedAt: new Date(),
      },
    });

    console.error("[tryon-worker] job failed", {
      jobId: job.id,
      provider: provider.name,
      attemptCount: job.attemptCount,
      maxAttempts: job.maxAttempts,
      error: errorMessage,
    });
  }
}

function updateProviderCircuit(errorMessage: string): void {
  if (!isProviderHealthError(errorMessage)) {
    providerCircuit.consecutiveProviderFailures = 0;
    return;
  }
  providerCircuit.consecutiveProviderFailures += 1;
  providerCircuit.lastError = errorMessage;
  if (providerCircuit.consecutiveProviderFailures < appConfig.tryOnProviderCircuitFailThreshold) {
    return;
  }

  const openUntilMs = Date.now() + appConfig.tryOnProviderCircuitOpenMs;
  if (openUntilMs <= providerCircuit.openUntilMs) {
    return;
  }
  providerCircuit.openUntilMs = openUntilMs;
  console.warn("[tryon-worker] provider circuit opened", {
    consecutiveProviderFailures: providerCircuit.consecutiveProviderFailures,
    openSec: Math.round(appConfig.tryOnProviderCircuitOpenMs / 1000),
    lastError: providerCircuit.lastError,
  });
}

function normalizeError(error: any): string {
  const raw = error?.response?.data?.error ?? error?.response?.data ?? error?.message ?? "unknown_error";
  return typeof raw === "string" ? raw : JSON.stringify(raw);
}

function isRetryableTryOnError(errorMessage: string): boolean {
  const normalized = errorMessage.toLowerCase();
  if (isSessionRefreshRetryableError(errorMessage)) {
    return true;
  }
  if (
    normalized.includes("session is not active") ||
    normalized.includes("session is missing") ||
    normalized.includes("run 'npm run tryon:browser:login'") ||
    normalized.includes("remote gemini browser is unavailable") ||
    normalized.includes("complete the first login") ||
    normalized.includes("chromium executable not found") ||
    normalized.includes("requires a garment image url") ||
    normalized.includes("requires a garment image source") ||
    normalized.includes("requires a local uploaded user image") ||
    normalized.includes("gemini image generation unavailable: image creation not available in current account/region") ||
    normalized.includes("image creation isn't available in your location") ||
    normalized.includes("not available in current account/region")
  ) {
    return false;
  }
  return true;
}

function isProviderHealthError(errorMessage: string): boolean {
  const normalized = errorMessage.toLowerCase();
  return (
    normalized.includes("session is not active") ||
    normalized.includes("session is missing") ||
    normalized.includes("remote gemini browser is unavailable") ||
    normalized.includes("readiness probe timeout") ||
    normalized.includes("timed out") ||
    normalized.includes("timeout") ||
    normalized.includes("cdp") ||
    normalized.includes("image generation unavailable") ||
    normalized.includes("provider refused image generation") ||
    normalized.includes("account is not fully signed in")
  );
}

function isSessionRefreshRetryableError(errorMessage: string): boolean {
  const normalized = errorMessage.toLowerCase();
  return (
    normalized.includes("gemini image generation unavailable: provider refused image generation for this session") ||
    normalized.includes("gemini image generation unavailable: account is not fully signed in for image generation")
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

void main().catch(async (error) => {
  console.error("[tryon-worker] fatal", error);
  await prisma.$disconnect();
  process.exit(1);
});
