import { prisma } from "./prisma";
import { appConfig } from "../config";
import { deleteTryOnAssetByStorageKey } from "./tryonAssets";

export const GUEST_TRYON_EMAIL_SUFFIX = "@guest.modernfashion.local";
const CLEANUP_INTERVAL_MS = 30 * 60 * 1000;

let lastCleanupAtMs = 0;

export function isGuestTryOnEmail(email: string): boolean {
  return email.trim().toLowerCase().endsWith(GUEST_TRYON_EMAIL_SUFFIX);
}

export async function enforceTryOnCreatePolicy(input: {
  userId: string;
  role: "admin" | "customer" | "guest";
}): Promise<{ ok: true } | { ok: false; status: number; code: string; error: string }> {
  if (input.role !== "guest") {
    return { ok: true };
  }

  const [activeJobs, latestJob] = await Promise.all([
    prisma.tryOnJob.count({
      where: {
        userId: input.userId,
        status: { in: ["queued", "processing"] },
      },
    }),
    prisma.tryOnJob.findFirst({
      where: { userId: input.userId },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    }),
  ]);

  if (activeJobs >= appConfig.tryOnGuestMaxActiveJobs) {
    return {
      ok: false,
      status: 429,
      code: "TRYON_ACTIVE_LIMIT",
      error: "Too many try-on jobs are already running for this guest session.",
    };
  }

  if (latestJob) {
    const cooldownMs = appConfig.tryOnGuestCreateCooldownSec * 1000;
    const elapsedMs = Date.now() - latestJob.createdAt.getTime();
    if (elapsedMs < cooldownMs) {
      return {
        ok: false,
        status: 429,
        code: "TRYON_COOLDOWN_ACTIVE",
        error: "Please wait a few seconds before starting another guest try-on job.",
      };
    }
  }

  return { ok: true };
}

export async function enforceTryOnQueueGuard(input: {
  userId: string;
}): Promise<
  | { ok: true; data: { userActiveJobs: number; globalActiveJobs: number; globalQueuedJobs: number } }
  | {
      ok: false;
      status: number;
      code: string;
      error: string;
      data: { userActiveJobs: number; globalActiveJobs: number; globalQueuedJobs: number };
    }
> {
  const [userActiveJobs, globalActiveJobs, globalQueuedJobs] = await Promise.all([
    prisma.tryOnJob.count({
      where: {
        userId: input.userId,
        status: { in: ["queued", "processing"] },
      },
    }),
    prisma.tryOnJob.count({
      where: {
        status: { in: ["queued", "processing"] },
      },
    }),
    prisma.tryOnJob.count({
      where: {
        status: "queued",
      },
    }),
  ]);

  const snapshot = { userActiveJobs, globalActiveJobs, globalQueuedJobs };

  if (userActiveJobs >= appConfig.tryOnUserMaxActiveJobs) {
    return {
      ok: false,
      status: 429,
      code: "TRYON_USER_ACTIVE_LIMIT",
      error: "You already have too many active try-on jobs. Wait until one finishes before creating a new job.",
      data: snapshot,
    };
  }

  if (globalActiveJobs >= appConfig.tryOnGlobalMaxActiveJobs || globalQueuedJobs >= appConfig.tryOnGlobalMaxQueueJobs) {
    return {
      ok: false,
      status: 503,
      code: "TRYON_QUEUE_BUSY",
      error: "Try-on queue is currently busy. Please retry in a moment.",
      data: snapshot,
    };
  }

  return {
    ok: true,
    data: snapshot,
  };
}

export async function cleanupExpiredTryOnGuestData(): Promise<number> {
  const nowMs = Date.now();
  const cutoff = new Date(nowMs - appConfig.tryOnGuestRetentionHours * 60 * 60 * 1000);
  const users = await prisma.user.findMany({
    where: {
      email: { endsWith: GUEST_TRYON_EMAIL_SUFFIX },
      createdAt: { lt: cutoff },
      orders: { none: {} },
      sessions: { none: {} },
      tryOnJobs: {
        none: {
          status: { in: ["queued", "processing"] },
        },
      },
    },
    select: {
      id: true,
      tryOnInputAssets: {
        select: {
          storageKey: true,
        },
      },
    },
    take: 100,
  });

  if (users.length === 0) {
    return 0;
  }

  for (const user of users) {
    for (const asset of user.tryOnInputAssets) {
      await deleteTryOnAssetByStorageKey(asset.storageKey).catch(() => undefined);
    }
  }

  await prisma.user.deleteMany({
    where: {
      id: {
        in: users.map((item) => item.id),
      },
    },
  });

  return users.length;
}

export async function maybeCleanupExpiredTryOnGuestData(): Promise<void> {
  const nowMs = Date.now();
  if (nowMs - lastCleanupAtMs < CLEANUP_INTERVAL_MS) {
    return;
  }
  lastCleanupAtMs = nowMs;
  await cleanupExpiredTryOnGuestData();
}
