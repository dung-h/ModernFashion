import { buildTryOnPreviewPlaceholder } from "./tryonPreviewPlaceholder";
import { BrowserDemoTryOnProvider } from "./browserTryOnProvider";
import { appConfig } from "../config";
import type { TryOnGarmentType } from "./tryOnCatalog";

export type TryOnProviderInput = {
  jobId: string;
  inputImageUrl: string;
  inputAssetPath?: string;
  garmentAssetPath?: string;
  garment?: {
    id: string;
    name: string;
    slug: string;
    categorySlug?: string | null;
    garmentType?: TryOnGarmentType;
    promptFocus?: string[];
  } | null;
  garmentImageUrl?: string | null;
  sizeHint?: string | null;
  poseMode?: string | null;
};

export type TryOnProviderResult = {
  previewUrl: string;
  metadata: Record<string, unknown>;
  providerJobId?: string;
};

export type TryOnProviderReadiness = {
  ready: boolean;
  provider: string;
  reason?: string;
  checkedAt: string;
  details?: Record<string, unknown>;
};

export interface TryOnProvider {
  readonly name: string;
  run(input: TryOnProviderInput): Promise<TryOnProviderResult>;
  checkReadiness?(): Promise<{ ready: boolean; reason?: string; details?: Record<string, unknown> }>;
}

class PlaceholderTryOnProvider implements TryOnProvider {
  readonly name = "placeholder";

  async run(input: TryOnProviderInput): Promise<TryOnProviderResult> {
    return {
      previewUrl: buildTryOnPreviewPlaceholder({
        jobId: input.jobId,
        garmentName: input.garment?.name,
        sizeHint: input.sizeHint,
        poseMode: input.poseMode,
        width: 1080,
        height: 1350,
      }),
      metadata: {
        placeholder: true,
        engine: "worker-placeholder-v1",
        profile: "fashion-aligned",
        inputAssetPath: input.inputAssetPath || null,
        garmentAssetPath: input.garmentAssetPath || null,
      },
    };
  }

  async checkReadiness(): Promise<{ ready: boolean; reason?: string; details?: Record<string, unknown> }> {
    return {
      ready: true,
      details: { mode: "placeholder" },
    };
  }
}

export function getTryOnProvider(): TryOnProvider {
  switch (appConfig.tryOnProvider) {
    case "placeholder":
      return new PlaceholderTryOnProvider();
    case "browser_demo":
      return new BrowserDemoTryOnProvider();
    default:
      throw new Error(`Unsupported TRYON_PROVIDER: ${appConfig.tryOnProvider}`);
  }
}

let readinessCache:
  | {
      expiresAtMs: number;
      value: TryOnProviderReadiness;
  }
  | null = null;
let readinessProbeInFlight: Promise<TryOnProviderReadiness> | null = null;

export async function getTryOnProviderReadiness(input?: {
  force?: boolean;
  cacheTtlMs?: number;
  maxWaitMs?: number;
  allowStaleOnTimeout?: boolean;
}): Promise<TryOnProviderReadiness> {
  const force = Boolean(input?.force);
  const cacheTtlMs = Math.max(0, input?.cacheTtlMs ?? 30000);
  const maxWaitMs = Math.max(200, input?.maxWaitMs ?? 8000);
  const allowStaleOnTimeout = input?.allowStaleOnTimeout !== false;
  const now = Date.now();

  if (!force && readinessCache && readinessCache.expiresAtMs > now) {
    return readinessCache.value;
  }

  if (!readinessProbeInFlight) {
    readinessProbeInFlight = runReadinessProbe(cacheTtlMs).finally(() => {
      readinessProbeInFlight = null;
    });
  }

  try {
    const value = await withTimeout(readinessProbeInFlight, maxWaitMs);
    return value;
  } catch (error: any) {
    const reason = typeof error?.message === "string" ? error.message : "Readiness probe failed";
    const timedOut = reason.toLowerCase().includes("timeout");
    if (timedOut && allowStaleOnTimeout && readinessCache) {
      return {
        ...readinessCache.value,
        details: {
          ...(readinessCache.value.details || {}),
          stale: true,
          probeTimeoutMs: maxWaitMs,
        },
      };
    }
    const provider = getTryOnProvider();
    const value: TryOnProviderReadiness = {
      ready: false,
      provider: provider.name,
      reason,
      checkedAt: new Date().toISOString(),
    };
    readinessCache = {
      expiresAtMs: Date.now() + cacheTtlMs,
      value,
    };
    return value;
  }
}

async function runReadinessProbe(cacheTtlMs: number): Promise<TryOnProviderReadiness> {
  const provider = getTryOnProvider();
  const checkedAt = new Date().toISOString();
  const fallbackReady: TryOnProviderReadiness = {
    ready: true,
    provider: provider.name,
    checkedAt,
  };

  if (!provider.checkReadiness) {
    readinessCache = {
      expiresAtMs: Date.now() + cacheTtlMs,
      value: fallbackReady,
    };
    return fallbackReady;
  }

  try {
    const probed = await provider.checkReadiness();
    const value: TryOnProviderReadiness = {
      ready: Boolean(probed.ready),
      provider: provider.name,
      reason: probed.reason,
      details: probed.details,
      checkedAt,
    };
    readinessCache = {
      expiresAtMs: Date.now() + cacheTtlMs,
      value,
    };
    return value;
  } catch (error: any) {
    const reason = typeof error?.message === "string" ? error.message : "Readiness probe failed";
    const value: TryOnProviderReadiness = {
      ready: false,
      provider: provider.name,
      reason,
      checkedAt,
    };
    readinessCache = {
      expiresAtMs: Date.now() + cacheTtlMs,
      value,
    };
    return value;
  }
}

async function withTimeout<T>(promise: Promise<T>, maxWaitMs: number): Promise<T> {
  return await Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => {
        reject(new Error(`Readiness probe timeout after ${maxWaitMs}ms`));
      }, maxWaitMs),
    ),
  ]);
}
