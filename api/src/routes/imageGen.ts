import { Router } from "express";
import { z } from "zod";
import { appConfig } from "../config";
import { enqueueImageGenerationJob } from "../lib/imageJobQueue";
import { getImageProvider, validateGradientKey } from "../lib/imageProvider";
import { prisma } from "../lib/prisma";

export const imageGenRouter = Router();

const generateSchema = z.object({
  productId: z.string().min(1),
  prompt: z.string().min(5),
  altText: z.string().max(150).optional(),
  width: z.coerce.number().int().min(256).max(2048).optional(),
  height: z.coerce.number().int().min(256).max(2048).optional(),
  style: z.string().max(60).optional(),
  maxAttempts: z.coerce.number().int().min(1).max(10).optional(),
  force: z.boolean().optional(),
});

const generateBatchSchema = z.object({
  productIds: z.array(z.string().min(1)).min(1).max(100),
  promptTemplate: z.string().min(5).optional(),
  altTextTemplate: z.string().max(200).optional(),
  width: z.coerce.number().int().min(256).max(2048).optional(),
  height: z.coerce.number().int().min(256).max(2048).optional(),
  style: z.string().max(60).optional(),
  maxAttempts: z.coerce.number().int().min(1).max(10).optional(),
  force: z.boolean().optional(),
});

const jobsQuerySchema = z.object({
  status: z.enum(["queued", "processing", "done", "failed", "cancelled"]).optional(),
  productId: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

imageGenRouter.get("/validate", async (_req, res) => {
  const result = await validateGradientKey();
  res.json({ ok: true, data: result });
});

imageGenRouter.post("/generate", async (req, res) => {
  try {
    const input = generateSchema.parse(req.body);

    const product = await prisma.product.findUnique({
      where: { id: input.productId },
      include: { category: true },
    });
    if (!product) {
      res.status(404).json({ ok: false, error: "Product not found" });
      return;
    }

    if (!appConfig.imageGenEnabled) {
      res.status(409).json({
        ok: false,
        error: "Image generation is disabled. Set IMAGE_GEN_ENABLED=true to enable.",
      });
      return;
    }

    const provider = getImageProvider();
    const queued = await enqueueImageGenerationJob({
      productId: input.productId,
      prompt: input.prompt,
      provider: provider.name,
      options: {
        width: input.width,
        height: input.height,
        style: input.style,
        altText: input.altText || product.name,
      },
      maxAttempts: input.maxAttempts,
      force: Boolean(input.force),
    });

    res.status(queued.reused ? 200 : 202).json({
      ok: true,
      data: {
        jobId: queued.job.id,
        status: queued.job.status,
        reused: queued.reused,
        dedupeKey: queued.job.dedupeKey,
      },
    });
  } catch (error: any) {
    res.status(400).json({ ok: false, error: error?.message || "Invalid request" });
  }
});

imageGenRouter.post("/generate-batch", async (req, res) => {
  try {
    const input = generateBatchSchema.parse(req.body);

    if (!appConfig.imageGenEnabled) {
      res.status(409).json({
        ok: false,
        error: "Image generation is disabled. Set IMAGE_GEN_ENABLED=true to enable.",
      });
      return;
    }

    const products = await prisma.product.findMany({
      where: { id: { in: input.productIds } },
      include: { category: true },
    });

    const productMap = new Map(products.map((p) => [p.id, p]));
    const provider = getImageProvider();
    const promptTemplate =
      input.promptTemplate ||
      "Premium e-commerce fashion photography, Product: {{name}}, Category: {{category}}, single item only, full garment visible, centered composition, neutral warm-gray studio background, softbox lighting, realistic fabric texture, sharp detail, vertical 4:5 frame, no text, no logo, no watermark";

    let queuedCount = 0;
    let reusedCount = 0;
    let skippedCount = 0;
    const jobs: Array<{ productId: string; jobId?: string; status: string; reused?: boolean; reason?: string }> = [];

    for (const productId of input.productIds) {
      const product = productMap.get(productId);
      if (!product) {
        skippedCount += 1;
        jobs.push({ productId, status: "skipped", reason: "product_not_found" });
        continue;
      }

      const prompt = applyTemplate(promptTemplate, {
        name: product.name,
        category: product.category.name,
        slug: product.slug,
      });
      const altText = applyTemplate(input.altTextTemplate || "{{name}}", {
        name: product.name,
        category: product.category.name,
        slug: product.slug,
      });

      const queued = await enqueueImageGenerationJob({
        productId,
        prompt,
        provider: provider.name,
        options: {
          width: input.width,
          height: input.height,
          style: input.style,
          altText,
        },
        maxAttempts: input.maxAttempts,
        force: Boolean(input.force),
      });

      if (queued.reused) {
        reusedCount += 1;
      } else {
        queuedCount += 1;
      }

      jobs.push({
        productId,
        jobId: queued.job.id,
        status: queued.job.status,
        reused: queued.reused,
      });
    }

    res.status(202).json({
      ok: true,
      data: {
        queued: queuedCount,
        reused: reusedCount,
        skipped: skippedCount,
        jobs,
      },
    });
  } catch (error: any) {
    res.status(400).json({ ok: false, error: error?.message || "Invalid request" });
  }
});

imageGenRouter.get("/jobs", async (req, res) => {
  try {
    const q = jobsQuerySchema.parse(req.query);
    const items = await prisma.imageGenerationJob.findMany({
      where: {
        ...(q.status ? { status: q.status } : {}),
        ...(q.productId ? { productId: q.productId } : {}),
      },
      include: {
        product: {
          select: { id: true, slug: true, name: true },
        },
        resultMedia: {
          select: { id: true, url: true, status: true, createdAt: true },
        },
      },
      orderBy: [{ createdAt: "desc" }],
      take: q.limit,
    });

    res.json({ ok: true, data: items });
  } catch (error: any) {
    res.status(400).json({ ok: false, error: error?.message || "Invalid request" });
  }
});

imageGenRouter.get("/jobs/:id", async (req, res) => {
  const item = await prisma.imageGenerationJob.findUnique({
    where: { id: req.params.id },
    include: {
      product: {
        select: { id: true, slug: true, name: true },
      },
      resultMedia: true,
    },
  });

  if (!item) {
    res.status(404).json({ ok: false, error: "Job not found" });
    return;
  }

  res.json({ ok: true, data: item });
});

imageGenRouter.post("/jobs/:id/requeue", async (req, res) => {
  const existing = await prisma.imageGenerationJob.findUnique({ where: { id: req.params.id } });
  if (!existing) {
    res.status(404).json({ ok: false, error: "Job not found" });
    return;
  }

  const updated = await prisma.imageGenerationJob.update({
    where: { id: existing.id },
    data: {
      status: "queued",
      nextRunAt: new Date(),
      lastError: null,
      startedAt: null,
      finishedAt: null,
      resultMediaId: null,
      attemptCount: 0,
    },
  });

  res.json({ ok: true, data: updated });
});

function applyTemplate(template: string, vars: Record<string, string>): string {
  let output = template;
  for (const [key, value] of Object.entries(vars)) {
    output = output.replaceAll(`{{${key}}}`, value);
  }
  return output;
}
