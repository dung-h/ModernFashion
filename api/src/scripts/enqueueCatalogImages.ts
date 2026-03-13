import { appConfig } from "../config";
import { enqueueImageGenerationJob } from "../lib/imageJobQueue";
import { getImageProvider } from "../lib/imageProvider";
import { prisma } from "../lib/prisma";

function envEnabled(name: string, fallback = false): boolean {
  const raw = process.env[name];
  if (!raw) {
    return fallback;
  }
  return ["1", "true", "yes", "on"].includes(raw.toLowerCase());
}

function toPrompt(name: string, category: string): string {
  const categoryDirection = (() => {
    const key = category.trim().toLowerCase();
    if (key === "outerwear") {
      return "structured silhouette, layered drape, premium tailoring emphasis";
    }
    if (key === "knitwear") {
      return "soft tactile knit texture, cozy luxury aesthetic, refined fabric grain";
    }
    if (key === "denim") {
      return "authentic denim weave details, modern cut, clean seam construction";
    }
    if (key === "accessories") {
      return "single accessory centered, high-detail material finish, premium product emphasis";
    }
    if (key === "footwear") {
      return "full pair composition, realistic leather texture, grounded shadow";
    }
    if (key === "men") {
      return "masculine contemporary styling, crisp structure, minimal palette";
    }
    if (key === "women") {
      return "elegant feminine drape, editorial silhouette, clean premium styling";
    }
    return "modern premium apparel styling, balanced silhouette";
  })();

  return [
    "Premium e-commerce fashion photography",
    `Product: ${name}`,
    `Category: ${category}`,
    categoryDirection,
    "single item only",
    "full garment visible, centered composition",
    "neutral warm-gray studio background",
    "softbox lighting, realistic fabric texture",
    "sharp focus, high detail, vertical 4:5 frame",
    "no text, no logo, no watermark, no extra props",
  ].join(", ");
}

async function main() {
  if (!appConfig.imageGenEnabled) {
    throw new Error("IMAGE_GEN_ENABLED=false. Enable image generation first.");
  }

  const provider = getImageProvider();
  const force = envEnabled("IMAGE_ENQUEUE_FORCE", false);
  const onlyMissing = envEnabled("IMAGE_ENQUEUE_ONLY_MISSING", true);
  const width = Number(process.env.IMAGE_ENQUEUE_WIDTH || 1024);
  const height = Number(process.env.IMAGE_ENQUEUE_HEIGHT || 1365);
  const style = process.env.IMAGE_ENQUEUE_STYLE || "editorial";

  const products = await prisma.product.findMany({
    where: { isActive: true },
    include: {
      category: true,
      media: {
        where: {
          sourceType: "generated",
          status: "ready",
        },
        take: 1,
      },
    },
    orderBy: [{ featured: "desc" }, { createdAt: "desc" }],
  });

  let queued = 0;
  let reused = 0;
  let skipped = 0;

  for (const product of products) {
    if (onlyMissing && product.media.length > 0 && !force) {
      skipped += 1;
      continue;
    }

    const result = await enqueueImageGenerationJob({
      productId: product.id,
      prompt: toPrompt(product.name, product.category.name),
      provider: provider.name,
      options: {
        width,
        height,
        style,
        altText: product.name,
      },
      force,
    });

    if (result.reused) {
      reused += 1;
    } else {
      queued += 1;
    }
  }

  console.log("enqueue catalog images done", {
    provider: provider.name,
    modelId: appConfig.gradientModelId,
    totalProducts: products.length,
    queued,
    reused,
    skipped,
    force,
    onlyMissing,
    width,
    height,
  });
}

void main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
