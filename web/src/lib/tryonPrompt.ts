type TryOnGarmentType = "upper_body" | "suit" | "outerwear" | "lower_body" | "dress" | "footwear" | "accessory" | "unknown";

export function buildTryOnPromptPreview(input: {
  garmentName?: string | null;
  garmentType?: TryOnGarmentType | null;
  sizeHint?: string | null;
  poseMode?: string | null;
  promptFocus?: string[] | null;
}): string {
  const garmentName = input.garmentName || "the selected garment";
  const garmentType = input.garmentType || "unknown";

  const garmentTypeInstruction =
    garmentType === "outerwear"
      ? "Replace only the outerwear layer on upper body. Keep inner top and lower outfit unchanged."
      : garmentType === "suit"
        ? "Replace only the suit jacket/blazer layer; keep shirt/tie, trousers/skirt, and shoes unchanged."
      : garmentType === "upper_body"
        ? "Replace only the upper-body garment on torso and arms."
      : garmentType === "lower_body"
          ? "Replace only the lower-body garment from waist down; keep top unchanged."
          : garmentType === "dress"
            ? "Replace top and bottom with the dress while preserving body proportions."
            : "Apply the garment reference to the person and keep scene consistency.";

  const poseInstruction =
    input.poseMode === "side"
      ? "Keep side-facing standing pose and same framing."
      : input.poseMode === "three-quarter"
        ? "Keep three-quarter standing pose and same framing."
        : "Keep front-facing standing pose and same framing.";

  return [
    "Create exactly one photorealistic virtual try-on image.",
    "Image 1 is the person. Image 2 is garment reference only.",
    `Apply ${garmentName} from image 2 onto the person in image 1.`,
    garmentTypeInstruction,
    "Keep identity, face, body shape, hands, pose, camera angle, and background from image 1 unchanged.",
    "Use garment color, silhouette, material texture, and key details from image 2.",
    "Output image only: no text, no collage, no logo, no watermark, no extra people.",
    input.sizeHint ? `Target fit: ${input.sizeHint}.` : "",
    poseInstruction,
  ]
    .filter(Boolean)
    .join(" ");
}
