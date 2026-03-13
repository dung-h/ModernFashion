import { appConfig } from "../config";

export type TryOnGarmentType =
  | "upper_body"
  | "suit"
  | "outerwear"
  | "lower_body"
  | "dress"
  | "footwear"
  | "accessory"
  | "unknown";

type ProductLike = {
  slug: string;
  name: string;
  imageUrl?: string | null;
  media?: Array<{
    url?: string | null;
  }> | null;
  category?: {
    slug?: string | null;
    name?: string | null;
  } | null;
};

type DemoPreset = {
  demoImagePath?: string;
  garmentType: Extract<TryOnGarmentType, "upper_body" | "suit" | "outerwear" | "lower_body" | "dress">;
  recommendedSizeHint: string;
  recommendedPoseMode: "front" | "three-quarter" | "side";
  promptFocus: string[];
  presetLabel: string;
};

export type TryOnGarmentProfile = {
  supported: boolean;
  garmentType: TryOnGarmentType;
  reason: string | null;
  demoImageUrl: string | null;
  recommendedSizeHint: string | null;
  recommendedPoseMode: "front" | "three-quarter" | "side" | null;
  promptFocus: string[];
  presetLabel: string | null;
};

const DEMO_PRESETS: Record<string, DemoPreset> = {
  "cotton-oxford-shirt": {
    demoImagePath: "/demo/tryon/garments/cotton-oxford-shirt-front.png",
    garmentType: "upper_body",
    recommendedSizeHint: "L",
    recommendedPoseMode: "front",
    promptFocus: [
      "Replace only the shirt on the torso and arms.",
      "Keep the black jeans, sneakers, watch, framing, and clean studio background unchanged.",
      "Preserve the crisp collar, front placket, buttons, and cuff structure of the oxford shirt.",
    ],
    presetLabel: "White Oxford Test",
  },
  "knit-polo-luxe": {
    demoImagePath: "/demo/tryon/garments/knit-polo-luxe-front.png",
    garmentType: "upper_body",
    recommendedSizeHint: "M",
    recommendedPoseMode: "front",
    promptFocus: [
      "Replace only the current top with the knit polo.",
      "Keep the lower-body outfit, pose, and background unchanged.",
      "Preserve the soft knit texture, short sleeves, and structured polo collar.",
    ],
    presetLabel: "Navy Polo Test",
  },
  "relaxed-wool-overshirt": {
    demoImagePath: "/demo/tryon/garments/relaxed-wool-overshirt-front.png",
    garmentType: "outerwear",
    recommendedSizeHint: "L",
    recommendedPoseMode: "front",
    promptFocus: [
      "Replace the upper-body outer layer with the overshirt.",
      "Keep the jeans, shoes, watch, pose, and background unchanged.",
      "Preserve the chest pockets, button placket, and soft charcoal wool texture.",
    ],
    presetLabel: "Charcoal Overshirt Test",
  },
  "sharp-lapel-suit-jacket": {
    garmentType: "suit",
    recommendedSizeHint: "L",
    recommendedPoseMode: "front",
    promptFocus: [
      "Replace only the tailored jacket layer and keep the shirt, tie, trousers, shoes, face, and background unchanged.",
      "Preserve lapel shape, shoulder line, button stance, and sleeve length accurately.",
      "Keep realistic wool texture, seam definition, and clean edge alignment around collar and cuffs.",
    ],
    presetLabel: "Tailored Suit Jacket Test",
  },
  "tapered-technical-pants": {
    garmentType: "lower_body",
    recommendedSizeHint: "W32",
    recommendedPoseMode: "front",
    promptFocus: [
      "Replace only the lower-body garment from waist to ankle.",
      "Keep the top, face, hair, pose, and scene unchanged.",
      "Preserve taper silhouette, pocket placement, and realistic fabric folds at knee and ankle.",
    ],
    presetLabel: "Technical Pants Test",
  },
  "tailored-wide-leg-trousers": {
    garmentType: "lower_body",
    recommendedSizeHint: "W28",
    recommendedPoseMode: "front",
    promptFocus: [
      "Replace only the lower-body garment from waist to ankle.",
      "Keep top, face, stance, and lighting unchanged.",
      "Preserve high-rise waistline, wide-leg drape, and pleat flow.",
    ],
    presetLabel: "Wide-leg Trouser Test",
  },
};

function toAbsoluteDemoUrl(demoImagePath: string): string {
  const base = appConfig.paymentWebBaseUrl.endsWith("/") ? appConfig.paymentWebBaseUrl : `${appConfig.paymentWebBaseUrl}/`;
  return new URL(demoImagePath.replace(/^\//, ""), base).toString();
}

function isPlaceholderReferenceUrl(url: string): boolean {
  return /(picsum\.photos|placehold\.co|dummyimage\.com|via\.placeholder\.com)/i.test(url);
}

function resolveProductReferenceImage(product: ProductLike): string | null {
  const mediaUrls = (product.media || [])
    .map((item) => item?.url?.trim() || "")
    .filter(Boolean);
  const firstStrongMedia = mediaUrls.find((url) => !isPlaceholderReferenceUrl(url));
  if (firstStrongMedia) {
    return firstStrongMedia;
  }
  if (mediaUrls.length > 0) {
    return mediaUrls[0];
  }

  const imageUrl = product.imageUrl?.trim() || "";
  if (imageUrl && !isPlaceholderReferenceUrl(imageUrl)) {
    return imageUrl;
  }
  return imageUrl || null;
}

function classifyGarmentType(product: ProductLike): TryOnGarmentType {
  const slug = `${product.slug} ${product.name}`.toLowerCase();
  const categorySlug = String(product.category?.slug || "").toLowerCase();

  if (categorySlug === "footwear" || /\b(sneaker|boot|loafer|heel|shoe)\b/.test(slug)) {
    return "footwear";
  }
  if (
    categorySlug === "accessories" ||
    /\b(bag|earring|scarf|belt|jewelry|necklace|ring|bracelet|wallet)\b/.test(slug)
  ) {
    return "accessory";
  }
  if (/\b(dress|gown)\b/.test(slug)) {
    return "dress";
  }
  if (/\b(suit|blazer|lapel)\b/.test(slug)) {
    return "suit";
  }
  if (/\b(skirt|trouser|trousers|pants|pant|jean|shorts)\b/.test(slug)) {
    return "lower_body";
  }
  if (
    categorySlug === "outerwear" ||
    /\b(jacket|coat|overshirt|blazer|vest|trench|puffer)\b/.test(slug)
  ) {
    return "outerwear";
  }
  if (
    categorySlug === "men" ||
    categorySlug === "women" ||
    categorySlug === "knitwear" ||
    /\b(shirt|top|polo|turtleneck|crewneck|cardigan|cami|sweater|knit)\b/.test(slug)
  ) {
    return "upper_body";
  }
  return "unknown";
}

function defaultSizeHint(garmentType: TryOnGarmentType): string | null {
  if (garmentType === "lower_body") return "W30 / W32";
  if (garmentType === "footwear" || garmentType === "accessory" || garmentType === "unknown") return null;
  return "M / L";
}

function defaultPromptFocus(garmentType: TryOnGarmentType): string[] {
  if (garmentType === "suit") {
    return [
      "Replace only the tailored jacket layer and keep shirt, tie, trousers, shoes, face, and background unchanged.",
      "Preserve lapel roll, shoulder structure, and button alignment.",
    ];
  }
  if (garmentType === "outerwear") {
    return [
      "Replace only the outer layer and keep inner top and lower-body outfit unchanged.",
      "Preserve zipper/button hardware and pocket placement.",
    ];
  }
  if (garmentType === "upper_body") {
    return [
      "Replace only the top garment on torso and arms.",
      "Keep pants/skirt/shoes, face, pose, and background unchanged.",
    ];
  }
  if (garmentType === "lower_body") {
    return [
      "Replace only the lower-body garment from waist down.",
      "Keep top, face, hands, background, and camera framing unchanged.",
    ];
  }
  if (garmentType === "dress") {
    return [
      "Replace outfit with the dress while preserving identity, pose, body proportions, and scene.",
      "Keep realistic drape, hemline, and fabric texture.",
    ];
  }
  return [];
}

export function getTryOnGarmentProfile(product: ProductLike | null | undefined): TryOnGarmentProfile {
  if (!product) {
    return {
      supported: false,
      garmentType: "unknown",
      reason: "Garment is missing.",
      demoImageUrl: null,
      recommendedSizeHint: null,
      recommendedPoseMode: null,
      promptFocus: [],
      presetLabel: null,
    };
  }

  const preset = DEMO_PRESETS[product.slug];
  if (preset) {
    const productReferenceImage = resolveProductReferenceImage(product);
    return {
      supported: true,
      garmentType: preset.garmentType,
      reason: null,
      // Prefer real product media to keep try-on reference aligned with catalog styling.
      demoImageUrl: productReferenceImage || (preset.demoImagePath ? toAbsoluteDemoUrl(preset.demoImagePath) : null),
      recommendedSizeHint: preset.recommendedSizeHint,
      recommendedPoseMode: preset.recommendedPoseMode,
      promptFocus: preset.promptFocus,
      presetLabel: preset.presetLabel,
    };
  }

  const garmentType = classifyGarmentType(product);
  const productReferenceImage = resolveProductReferenceImage(product);
  const isBlockedType = garmentType === "footwear" || garmentType === "accessory" || garmentType === "unknown";
  const supported = !isBlockedType && Boolean(productReferenceImage);
  let reason: string | null = null;

  if (!supported) {
    if (garmentType === "footwear" || garmentType === "accessory") {
      reason = "Try-on beta currently supports tops, outerwear, suits, trousers, and dresses (not footwear/accessories).";
    } else if (garmentType === "unknown") {
      reason = "Garment type could not be classified for reliable try-on output.";
    } else if (!productReferenceImage) {
      reason = "No clean garment reference image found for this item.";
    } else {
      reason = "This garment is temporarily unavailable for try-on.";
    }
  }

  return {
    supported,
    garmentType,
    reason,
    demoImageUrl: productReferenceImage,
    recommendedSizeHint: defaultSizeHint(garmentType),
    recommendedPoseMode: supported ? "front" : null,
    promptFocus: supported ? defaultPromptFocus(garmentType) : [],
    presetLabel: null,
  };
}
