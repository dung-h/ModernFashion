import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { appConfig } from "../config";
import { hashPassword } from "../lib/auth";
import { prisma } from "../lib/prisma";
import {
  enforceTryOnCreatePolicy,
  enforceTryOnQueueGuard,
  GUEST_TRYON_EMAIL_SUFFIX,
  maybeCleanupExpiredTryOnGuestData,
} from "../lib/tryonLifecycle";
import {
  isAllowedTryOnMimeType,
  persistTryOnUpload,
  readTryOnImageMetadataFromPath,
  resolveTryOnAssetPath,
} from "../lib/tryonAssets";
import { importTryOnImageFromUrl } from "../lib/tryonUrlImport";
import { getTryOnGarmentProfile, type TryOnGarmentType } from "../lib/tryOnCatalog";
import { signTryOnGuestToken, verifyTryOnGuestToken } from "../lib/tryonGuestToken";
import { getTryOnProviderReadiness } from "../lib/tryOnProvider";

export const tryOnRouter = Router();
const GUEST_TOKEN_HEADER = "x-tryon-guest-token";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: appConfig.tryOnInputMaxFileBytes,
  },
  fileFilter: (_req, file, callback) => {
    if (!isAllowedTryOnMimeType(file.mimetype)) {
      callback(new Error("Unsupported file type. Only JPG, PNG, and WebP are allowed."));
      return;
    }
    callback(null, true);
  },
});

const createSchema = z
  .object({
    userImage: z.string().url().optional(),
    userImageAssetId: z.string().optional(),
    garmentId: z.string().optional(),
    garmentImage: z.string().url().optional(),
    garmentImageAssetId: z.string().optional(),
    garmentLabel: z.string().max(120).optional(),
    sizeHint: z.string().max(40).optional(),
    poseMode: z.string().max(40).optional(),
  })
  .superRefine((value, ctx) => {
    if (!value.userImage && !value.userImageAssetId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Provide either userImage or userImageAssetId.",
      });
    }
    if (value.userImage && value.userImageAssetId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Use only one input source: userImage or userImageAssetId.",
      });
    }
    if (!value.garmentId && !value.garmentImage && !value.garmentImageAssetId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Provide either garmentId or custom garment image (garmentImage or garmentImageAssetId).",
      });
    }
    if (value.garmentImage && value.garmentImageAssetId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Use only one custom garment source: garmentImage or garmentImageAssetId.",
      });
    }
    if (value.garmentId && (value.garmentImage || value.garmentImageAssetId)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Use either garmentId or custom garment source, not both.",
      });
    }
  });

const uploadFromUrlSchema = z.object({
  url: z.string().url().max(2048),
});

type TryOnActor = {
  userId: string;
  role: "admin" | "customer" | "guest";
  guestToken?: string;
};

type TryOnJobStatus = "queued" | "processing" | "done" | "failed";
type OwnedTryOnAsset = {
  id: string;
  storageKey: string;
  mimeType: string;
  sizeBytes: number;
};

function readGuestToken(req: Request): string {
  return (req.header(GUEST_TOKEN_HEADER) || req.query.guestToken || "").toString().trim();
}

function estimateTryOnWaitSec(input: { status: TryOnJobStatus; queueAhead: number }): number {
  if (input.status === "done" || input.status === "failed") {
    return 0;
  }
  const queueAhead = Math.max(0, input.queueAhead);
  if (appConfig.tryOnProvider === "placeholder") {
    return 8 + queueAhead * 4;
  }
  const base = input.status === "processing" ? 50 : 85;
  return Math.min(420, base + queueAhead * 25);
}

async function resolveTryOnActor(req: Request): Promise<TryOnActor | null> {
  if (req.auth?.sub) {
    return {
      userId: req.auth.sub,
      role: req.auth.role,
    };
  }

  const rawGuestToken = readGuestToken(req);
  if (!rawGuestToken) {
    return null;
  }

  const guestUserId = verifyTryOnGuestToken(rawGuestToken);
  if (!guestUserId) {
    return null;
  }

  const guestUser = await prisma.user.findUnique({
    where: { id: guestUserId },
    select: { id: true },
  });
  if (!guestUser) {
    return null;
  }

  return {
    userId: guestUser.id,
    role: "guest",
    guestToken: rawGuestToken,
  };
}

async function createGuestActor(): Promise<TryOnActor> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const nonce = randomUUID().replace(/-/g, "");
    const email = `guest.${Date.now()}.${nonce.slice(0, 12)}${GUEST_TRYON_EMAIL_SUFFIX}`;
    try {
      const guestUser = await prisma.user.create({
        data: {
          email,
          fullName: "Guest Try-on User",
          passwordHash: await hashPassword(randomUUID()),
        },
        select: { id: true },
      });
      return {
        userId: guestUser.id,
        role: "guest",
        guestToken: signTryOnGuestToken(guestUser.id),
      };
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) {
        throw error;
      }
    }
  }
  throw new Error("Unable to create guest try-on session");
}

async function resolveOwnedAsset(assetId: string, actor: TryOnActor) {
  const asset = await prisma.tryOnInputAsset.findUnique({
    where: { id: assetId },
  });
  if (!asset) {
    return { kind: "error" as const, status: 404, payload: { ok: false, error: "Input asset not found" } };
  }
  if (actor.role !== "admin" && asset.userId !== actor.userId) {
    return { kind: "error" as const, status: 403, payload: { ok: false, error: "Forbidden" } };
  }
  return { kind: "ok" as const, asset };
}

function validateUserPhotoMetadata(input: {
  width: number;
  height: number;
  garmentType: TryOnGarmentType;
}): { ok: true } | { ok: false; code: string; error: string } {
  const { width, height, garmentType } = input;
  if (width < 300 || height < 420) {
    return {
      ok: false,
      code: "TRYON_INPUT_TOO_SMALL",
      error: "User photo is too small. Use an image at least 300x420.",
    };
  }
  const aspectRatio = width / Math.max(1, height);
  if (aspectRatio < 0.3 || aspectRatio > 1.05) {
    return {
      ok: false,
      code: "TRYON_INPUT_ASPECT_UNSUPPORTED",
      error: "User photo aspect ratio is not supported. Use a portrait image with full upper/lower body visibility.",
    };
  }
  if ((garmentType === "lower_body" || garmentType === "dress" || garmentType === "suit") && height < 520) {
    return {
      ok: false,
      code: "TRYON_FULL_BODY_REQUIRED",
      error: "This garment type needs a taller full-body portrait for stable try-on output.",
    };
  }
  return { ok: true };
}

function validateGarmentMetadata(input: {
  width: number;
  height: number;
  garmentType: TryOnGarmentType;
}): { ok: true } | { ok: false; code: string; error: string } {
  const { width, height, garmentType } = input;
  if (width < 260 || height < 260) {
    return {
      ok: false,
      code: "TRYON_GARMENT_TOO_SMALL",
      error: "Garment reference is too small. Use at least 260x260.",
    };
  }
  if (garmentType === "dress" && height < Math.floor(width * 1.15)) {
    return {
      ok: false,
      code: "TRYON_GARMENT_SHAPE_UNSUPPORTED",
      error: "Dress reference should be a vertical full-garment image for better fitting quality.",
    };
  }
  return { ok: true };
}

function buildAssetPath(assetId: string): string {
  return `/api/tryon/uploads/${assetId}`;
}

function parseProviderMeta(raw: string | null) {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function asBooleanFlag(value: unknown): boolean {
  const raw = String(value ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

async function withUpload(req: Request, res: Response): Promise<Express.Multer.File> {
  return new Promise((resolve, reject) => {
    upload.single("file")(req, res, (error) => {
      if (error) {
        reject(error);
        return;
      }
      if (!req.file) {
        reject(new Error("File is required"));
        return;
      }
      resolve(req.file);
    });
  });
}

tryOnRouter.post("/uploads", async (req, res) => {
  try {
    await maybeCleanupExpiredTryOnGuestData();
    const actor = (await resolveTryOnActor(req)) || (await createGuestActor());
    const file = await withUpload(req, res);
    const stored = await persistTryOnUpload({
      userId: actor.userId,
      mimeType: file.mimetype,
      originalName: file.originalname,
      buffer: file.buffer,
    });

    const asset = await prisma.tryOnInputAsset.create({
      data: {
        userId: actor.userId,
        storageKey: stored.storageKey,
        originalName: stored.originalName || null,
        mimeType: stored.mimeType,
        sizeBytes: stored.sizeBytes,
      },
    });

    res.status(201).json({
      ok: true,
      data: {
        assetId: asset.id,
        mimeType: asset.mimeType,
        sizeBytes: asset.sizeBytes,
        ...(actor.role === "guest" ? { guestToken: actor.guestToken } : {}),
      },
    });
  } catch (error: any) {
    res.status(400).json({ ok: false, error: error?.message || "Upload failed" });
  }
});

tryOnRouter.post("/uploads/from-url", async (req, res) => {
  try {
    await maybeCleanupExpiredTryOnGuestData();
    const actor = (await resolveTryOnActor(req)) || (await createGuestActor());
    const input = uploadFromUrlSchema.parse(req.body || {});
    const imported = await importTryOnImageFromUrl(input.url, appConfig.tryOnInputMaxFileBytes);

    const stored = await persistTryOnUpload({
      userId: actor.userId,
      mimeType: imported.mimeType,
      originalName: imported.originalName,
      buffer: imported.buffer,
    });

    const asset = await prisma.tryOnInputAsset.create({
      data: {
        userId: actor.userId,
        storageKey: stored.storageKey,
        originalName: stored.originalName || null,
        mimeType: stored.mimeType,
        sizeBytes: stored.sizeBytes,
      },
    });

    res.status(201).json({
      ok: true,
      data: {
        assetId: asset.id,
        mimeType: asset.mimeType,
        sizeBytes: asset.sizeBytes,
        resolvedImageUrl: imported.resolvedImageUrl,
        sourceType: imported.sourceType,
        ...(actor.role === "guest" ? { guestToken: actor.guestToken } : {}),
      },
    });
  } catch (error: any) {
    res.status(400).json({ ok: false, error: error?.message || "URL import failed" });
  }
});

tryOnRouter.get("/uploads/:assetId", async (req, res) => {
  const actor = await resolveTryOnActor(req);
  if (!actor) {
    res.status(401).json({ ok: false, error: "Unauthorized" });
    return;
  }

  const owned = await resolveOwnedAsset(req.params.assetId, actor);
  if (owned.kind === "error") {
    res.status(owned.status).json(owned.payload);
    return;
  }

  res.type(owned.asset.mimeType);
  res.sendFile(resolveTryOnAssetPath(owned.asset.storageKey));
});

tryOnRouter.post("/jobs", async (req, res) => {
  try {
    await maybeCleanupExpiredTryOnGuestData();
    const actor = (await resolveTryOnActor(req)) || (await createGuestActor());
    const allowed = await enforceTryOnCreatePolicy(actor);
    if (!allowed.ok) {
      res.status(allowed.status).json({ ok: false, error: allowed.error, code: allowed.code });
      return;
    }

    const input = createSchema.parse(req.body);
    const queueGuard = await enforceTryOnQueueGuard({ userId: actor.userId });
    if (!queueGuard.ok) {
      const estimatedWaitSec = estimateTryOnWaitSec({
        status: "queued",
        queueAhead: queueGuard.data.globalQueuedJobs,
      });
      res.status(queueGuard.status).json({
        ok: false,
        error: queueGuard.error,
        code: queueGuard.code,
        data: {
          ...queueGuard.data,
          estimatedWaitSec,
        },
      });
      return;
    }

    if (appConfig.tryOnProvider === "browser_demo" && input.userImage) {
      res.status(400).json({
        ok: false,
        error: "Browser demo provider requires uploaded user image first. Use /api/tryon/uploads or /api/tryon/uploads/from-url.",
        code: "TRYON_UPLOAD_REQUIRED",
      });
      return;
    }
    if (actor.role === "guest" && input.userImage) {
      res.status(400).json({
        ok: false,
        error: "Guest try-on requires file upload first. Use /api/tryon/uploads and pass userImageAssetId.",
        code: "TRYON_UPLOAD_REQUIRED",
      });
      return;
    }

    const readiness = await getTryOnProviderReadiness({
      cacheTtlMs: 20000,
      maxWaitMs: 7000,
      allowStaleOnTimeout: true,
    });
    if (!readiness.ready) {
      res.status(503).json({
        ok: false,
        error: readiness.reason || "Try-on provider is temporarily unavailable.",
        code: "TRYON_PROVIDER_UNAVAILABLE",
        data: readiness,
      });
      return;
    }
    if (actor.role === "guest" && input.garmentImage) {
      res.status(400).json({
        ok: false,
        error:
          "Guest custom garment URL is not accepted directly. Import first with /api/tryon/uploads/from-url and pass garmentImageAssetId.",
        code: "TRYON_GARMENT_UPLOAD_REQUIRED",
      });
      return;
    }

    let assetId: string | null = null;
    let userAsset: OwnedTryOnAsset | null = null;
    let inputImageUrl = input.userImage || "";
    if (input.userImageAssetId) {
      const owned = await resolveOwnedAsset(input.userImageAssetId, actor);
      if (owned.kind === "error") {
        res.status(owned.status).json(owned.payload);
        return;
      }
      assetId = owned.asset.id;
      userAsset = owned.asset;
      inputImageUrl = buildAssetPath(owned.asset.id);
    }

    let garmentAssetId: string | null = null;
    let garmentInputAsset: OwnedTryOnAsset | null = null;
    let garmentImageUrl: string | null = input.garmentImage || null;
    let garmentLabel: string | null = input.garmentLabel?.trim() || null;
    let selectedGarmentType: TryOnGarmentType = "upper_body";
    if (input.garmentImageAssetId) {
      const owned = await resolveOwnedAsset(input.garmentImageAssetId, actor);
      if (owned.kind === "error") {
        res.status(owned.status).json(owned.payload);
        return;
      }
      garmentAssetId = owned.asset.id;
      garmentInputAsset = owned.asset;
      garmentImageUrl = buildAssetPath(owned.asset.id);
    }

    if (input.garmentId) {
      const product = await prisma.product.findUnique({
        where: { id: input.garmentId },
        include: {
          category: {
            select: {
              slug: true,
              name: true,
            },
          },
          media: {
            where: {
              status: "ready",
            },
            orderBy: [{ sourceType: "desc" }, { createdAt: "desc" }, { sortOrder: "asc" }],
            take: 6,
            select: {
              url: true,
            },
          },
        },
      });
      if (!product) {
        res.status(404).json({ ok: false, error: "Garment not found" });
        return;
      }
      const profile = getTryOnGarmentProfile(product);
      if (appConfig.tryOnProvider === "browser_demo" && !profile.supported) {
        res.status(400).json({
          ok: false,
          error: profile.reason || "This garment is not supported in the current try-on beta.",
          code: "TRYON_GARMENT_UNSUPPORTED",
        });
        return;
      }
      selectedGarmentType = profile.garmentType;
      garmentLabel = product.name;
    }

    if (!input.garmentId && !input.garmentImageAssetId && !input.garmentImage) {
      selectedGarmentType = "upper_body";
    } else if (!input.garmentId && input.garmentImageAssetId) {
      selectedGarmentType = "upper_body";
    }

    if (appConfig.tryOnProvider === "browser_demo") {
      if (userAsset) {
        const userAssetMetadata = await readTryOnImageMetadataFromPath({
          absolutePath: resolveTryOnAssetPath(userAsset.storageKey),
          mimeType: userAsset.mimeType,
        });
        if (!userAssetMetadata) {
          res.status(400).json({
            ok: false,
            error: "Could not validate user photo dimensions. Upload a clear JPG/PNG/WebP portrait.",
            code: "TRYON_INPUT_METADATA_UNAVAILABLE",
          });
          return;
        }
        const userValidation = validateUserPhotoMetadata({
          width: userAssetMetadata.width,
          height: userAssetMetadata.height,
          garmentType: selectedGarmentType,
        });
        if (!userValidation.ok) {
          res.status(400).json({
            ok: false,
            error: userValidation.error,
            code: userValidation.code,
            data: {
              width: userAssetMetadata.width,
              height: userAssetMetadata.height,
              garmentType: selectedGarmentType,
            },
          });
          return;
        }
      }

      if (garmentInputAsset) {
        const garmentMetadata = await readTryOnImageMetadataFromPath({
          absolutePath: resolveTryOnAssetPath(garmentInputAsset.storageKey),
          mimeType: garmentInputAsset.mimeType,
        });
        if (!garmentMetadata) {
          res.status(400).json({
            ok: false,
            error: "Could not validate garment reference dimensions. Upload a clean garment image.",
            code: "TRYON_GARMENT_METADATA_UNAVAILABLE",
          });
          return;
        }
        const garmentValidation = validateGarmentMetadata({
          width: garmentMetadata.width,
          height: garmentMetadata.height,
          garmentType: selectedGarmentType,
        });
        if (!garmentValidation.ok) {
          res.status(400).json({
            ok: false,
            error: garmentValidation.error,
            code: garmentValidation.code,
            data: {
              width: garmentMetadata.width,
              height: garmentMetadata.height,
              garmentType: selectedGarmentType,
            },
          });
          return;
        }
      }
    }

    const job = await prisma.tryOnJob.create({
      data: {
        userId: actor.userId,
        inputAssetId: assetId,
        garmentAssetId,
        garmentId: input.garmentId || null,
        inputImageUrl,
        garmentImageUrl,
        garmentLabel,
        sizeHint: input.sizeHint || null,
        poseMode: input.poseMode || null,
        status: "queued",
        maxAttempts: appConfig.tryOnWorkerMaxAttempts,
        nextRunAt: new Date(),
      },
    });
    const queueAhead = await prisma.tryOnJob.count({
      where: {
        status: { in: ["queued", "processing"] },
        createdAt: { lt: job.createdAt },
      },
    });
    const estimatedWaitSec = estimateTryOnWaitSec({
      status: job.status as TryOnJobStatus,
      queueAhead,
    });

    res.status(201).json({
      ok: true,
      data: {
        jobId: job.id,
        status: job.status,
        createdAt: job.createdAt,
        queueAhead,
        estimatedWaitSec,
        garmentMode: job.garmentId ? "catalog" : "custom_image",
        ...(actor.role === "guest" ? { guestToken: actor.guestToken } : {}),
      },
    });
  } catch (error: any) {
    res.status(400).json({ ok: false, error: error?.message || "Invalid request" });
  }
});

tryOnRouter.get("/provider-status", async (req, res) => {
  const force = asBooleanFlag(req.query.refresh);
  const readiness = await getTryOnProviderReadiness({
    force,
    cacheTtlMs: 15000,
    maxWaitMs: 6000,
    allowStaleOnTimeout: true,
  });
  res.json({
    ok: true,
    data: readiness,
  });
});

tryOnRouter.get("/jobs/:jobId", async (req, res) => {
  const actor = await resolveTryOnActor(req);
  if (!actor) {
    res.status(401).json({ ok: false, error: "Unauthorized" });
    return;
  }

  const job = await prisma.tryOnJob.findUnique({
    where: { id: req.params.jobId },
    include: {
      garment: {
        select: {
          id: true,
          name: true,
          slug: true,
        },
      },
    },
  });

  if (!job) {
    res.status(404).json({ ok: false, error: "Job not found" });
    return;
  }

  if (job.userId !== actor.userId && actor.role !== "admin") {
    res.status(403).json({ ok: false, error: "Forbidden" });
    return;
  }

  const queueAhead =
    job.status === "queued" || job.status === "processing"
      ? await prisma.tryOnJob.count({
          where: {
            status: { in: ["queued", "processing"] },
            createdAt: { lt: job.createdAt },
          },
        })
      : 0;
  const estimatedWaitSec = estimateTryOnWaitSec({
    status: job.status as TryOnJobStatus,
    queueAhead,
  });

  res.json({
    ok: true,
    data: {
      jobId: job.id,
      status: job.status,
      previewUrl: job.resultPreviewUrl,
      error: job.errorMessage,
      inputImageUrl: job.inputImageUrl,
      inputAssetId: job.inputAssetId,
      garmentImageUrl: job.garmentImageUrl,
      garmentAssetId: job.garmentAssetId,
      garmentLabel: job.garmentLabel,
      poseMode: job.poseMode,
      sizeHint: job.sizeHint,
      garment: job.garment,
      provider: job.providerName,
      providerJobId: job.providerJobId,
      providerMeta: parseProviderMeta(job.providerMetaJson),
      attemptCount: job.attemptCount,
      queueAhead,
      estimatedWaitSec,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
    },
  });
});

tryOnRouter.get("/me/tryon-jobs", async (req, res) => {
  const actor = await resolveTryOnActor(req);
  if (!actor) {
    res.status(401).json({ ok: false, error: "Unauthorized" });
    return;
  }

  const jobs = await prisma.tryOnJob.findMany({
    where: { userId: actor.userId },
    include: {
      garment: {
        select: {
          id: true,
          name: true,
          slug: true,
        },
      },
    },
    orderBy: { createdAt: "desc" },
    take: 30,
  });

  res.json({
    ok: true,
    data: jobs.map((job) => ({
      ...job,
      provider: job.providerName,
      providerMeta: parseProviderMeta(job.providerMetaJson),
    })),
  });
});
