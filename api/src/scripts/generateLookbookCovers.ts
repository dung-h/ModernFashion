import { appConfig } from "../config";
import { getImageProvider } from "../lib/imageProvider";
import { prisma } from "../lib/prisma";

type ThemeDirection = {
  vibe: string;
  palette: string;
  lighting: string;
};

const THEME_MAP: Record<string, ThemeDirection> = {
  "city-tailoring": {
    vibe: "confident metropolitan tailoring editorial",
    palette: "charcoal, ivory, muted steel",
    lighting: "soft directional daylight through modern architecture",
  },
  "monochrome-weekend": {
    vibe: "relaxed monochrome off-duty luxury",
    palette: "black, white, graphite",
    lighting: "clean overcast daylight, minimal contrast",
  },
  "resort-linen": {
    vibe: "lightweight resort-inspired editorial",
    palette: "sand, oat, warm beige",
    lighting: "sunlit soft shadows, airy atmosphere",
  },
  "after-dark-edit": {
    vibe: "evening luxury campaign",
    palette: "deep black, espresso, gold accents",
    lighting: "cinematic low-key studio lighting",
  },
  "utility-street": {
    vibe: "urban utility street editorial",
    palette: "indigo, olive, graphite",
    lighting: "city dusk ambient with soft fill",
  },
};

function buildLookbookPrompt(lookbook: {
  slug: string;
  title: string;
  description: string | null;
  itemNames: string[];
}) {
  const direction =
    THEME_MAP[lookbook.slug] ||
    ({
      vibe: "high-end fashion lookbook campaign",
      palette: "neutral luxury tones",
      lighting: "soft editorial studio lighting",
    } satisfies ThemeDirection);

  const garments = lookbook.itemNames.slice(0, 4).join(", ");

  return [
    "Luxury fashion lookbook cover image",
    `Collection title: ${lookbook.title}`,
    `Theme vibe: ${direction.vibe}`,
    `Color palette: ${direction.palette}`,
    `Lighting: ${direction.lighting}`,
    lookbook.description ? `Storyline: ${lookbook.description}` : "",
    `Featured garments inspired by: ${garments}`,
    "cohesive styling and silhouette harmony",
    "single campaign frame, magazine-quality composition",
    "vertical 4:5 framing",
    "no text, no logo, no watermark",
  ]
    .filter(Boolean)
    .join(", ");
}

async function main() {
  if (!appConfig.imageGenEnabled) {
    throw new Error("IMAGE_GEN_ENABLED=false. Enable image generation first.");
  }

  const provider = getImageProvider();
  const width = Number(process.env.LOOKBOOK_COVER_WIDTH || 1200);
  const height = Number(process.env.LOOKBOOK_COVER_HEIGHT || 1500);
  const style = process.env.LOOKBOOK_COVER_STYLE || "luxury-editorial";
  const force = ["1", "true", "yes", "on"].includes((process.env.LOOKBOOK_COVER_FORCE || "true").toLowerCase());

  const lookbooks = await prisma.lookbook.findMany({
    where: { published: true },
    include: {
      items: {
        orderBy: [{ sortOrder: "asc" }],
        include: {
          product: {
            include: {
              media: {
                orderBy: [{ sourceType: "desc" }, { createdAt: "desc" }, { sortOrder: "asc" }],
                take: 1,
              },
            },
          },
        },
      },
    },
    orderBy: [{ updatedAt: "desc" }],
  });

  let done = 0;
  let skipped = 0;
  let failed = 0;

  for (const lookbook of lookbooks) {
    const hasCover = typeof lookbook.coverImage === "string" && lookbook.coverImage.trim().length > 0;
    if (!force && hasCover) {
      skipped += 1;
      continue;
    }

    const itemNames = lookbook.items.map((item) => item.product.name);
    if (itemNames.length === 0) {
      skipped += 1;
      continue;
    }

    const prompt = buildLookbookPrompt({
      slug: lookbook.slug,
      title: lookbook.title,
      description: lookbook.description,
      itemNames,
    });

    try {
      const result = await provider.generateFromPrompt(prompt, {
        width,
        height,
        style,
      });

      await prisma.lookbook.update({
        where: { id: lookbook.id },
        data: {
          coverImage: result.url,
        },
      });

      done += 1;
    } catch (error: any) {
      const fallback = lookbook.items[0]?.product?.media[0]?.url;
      if (fallback) {
        await prisma.lookbook.update({
          where: { id: lookbook.id },
          data: {
            coverImage: fallback,
          },
        });
        done += 1;
      } else {
        failed += 1;
      }
      console.warn("lookbook cover generation issue", {
        lookbook: lookbook.slug,
        error: error?.message || String(error),
        fallback: Boolean(fallback),
      });
    }
  }

  console.log("generate lookbook covers done", {
    provider: provider.name,
    modelId: appConfig.gradientModelId,
    total: lookbooks.length,
    done,
    skipped,
    failed,
    force,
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
