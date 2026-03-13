import fs from "node:fs";
import path from "node:path";
import type { Page } from "playwright-core";
import { appConfig } from "../config";
import type { TryOnGarmentType } from "./tryOnCatalog";

const COMMON_CHROMIUM_PATHS = [
  "/usr/bin/chromium-browser",
  "/usr/bin/chromium",
  "/snap/bin/chromium",
];

export function resolveRuntimePath(relativeOrAbsolutePath: string): string {
  if (path.isAbsolute(relativeOrAbsolutePath)) {
    return relativeOrAbsolutePath;
  }
  return path.resolve(process.cwd(), relativeOrAbsolutePath);
}

export function ensureDirectory(dirPath: string): string {
  fs.mkdirSync(dirPath, { recursive: true });
  return dirPath;
}

export function resolveGeminiStatePath(): string {
  const target = resolveRuntimePath(appConfig.tryOnBrowserStatePath);
  ensureDirectory(path.dirname(target));
  return target;
}

export function resolveGeminiDebugDir(): string {
  return ensureDirectory(resolveRuntimePath(appConfig.tryOnBrowserDebugDir));
}

export function resolveChromiumExecutablePath(): string | undefined {
  if (appConfig.tryOnBrowserExecutablePath) {
    return appConfig.tryOnBrowserExecutablePath;
  }
  for (const candidate of COMMON_CHROMIUM_PATHS) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // ignore
    }
  }
  return undefined;
}

export function assertGeminiSessionStateExists(): string {
  const statePath = resolveGeminiStatePath();
  if (!fs.existsSync(statePath)) {
    throw new Error(
      `Gemini browser session is missing. Run 'npm run tryon:browser:login' in a GUI-capable environment first. Expected state file: ${statePath}`,
    );
  }
  return statePath;
}

export async function isGeminiSessionReady(page: Page): Promise<boolean> {
  const url = page.url();
  if (/accounts\.google\.com/i.test(url)) {
    return false;
  }

  // Gemini landing page can still render a prompt box while signed out.
  // Guard against false-ready by checking common sign-in affordances first.
  try {
    const signInButton = page.getByRole("button", { name: /^\s*sign in\s*$/i }).first();
    if (await signInButton.isVisible({ timeout: 600 })) {
      return false;
    }
  } catch {
    // ignore
  }
  try {
    const signInForUpload = page.getByText(/sign in to upload files/i).first();
    if (await signInForUpload.isVisible({ timeout: 600 })) {
      return false;
    }
  } catch {
    // ignore
  }

  const hasPrompt = await firstVisible(page, [
    'textarea',
    '[contenteditable="true"]',
    '[aria-label*="prompt" i]',
    '[aria-label*="message" i]',
    'rich-textarea',
  ]);
  return hasPrompt;
}

export async function firstVisible(page: Page, selectors: string[]): Promise<boolean> {
  for (const selector of selectors) {
    try {
      const locator = page.locator(selector).first();
      if (await locator.isVisible({ timeout: 1000 })) {
        return true;
      }
    } catch {
      // ignore
    }
  }
  return false;
}

export function buildGeminiTryOnPrompt(input: {
  garmentName?: string | null;
  garmentType?: TryOnGarmentType | null;
  sizeHint?: string | null;
  poseMode?: string | null;
  promptFocus?: string[] | null;
}): string {
  const garmentName = input.garmentName || "the provided garment";
  const garmentType = input.garmentType || "unknown";
  const sizeHint = input.sizeHint ? `Target fit: ${input.sizeHint}.` : "";
  const poseMode =
    input.poseMode === "side"
      ? "Keep side-facing standing pose and same framing."
      : input.poseMode === "three-quarter"
        ? "Keep three-quarter standing pose and same framing."
        : "Keep front-facing standing pose and same framing.";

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

  return [
    "Create exactly one photorealistic virtual try-on image.",
    "Image 1 is the person. Image 2 is garment reference only.",
    `Apply ${garmentName} from image 2 onto the person in image 1.`,
    garmentTypeInstruction,
    "Keep identity, face, body shape, hands, pose, camera angle, and background from image 1 unchanged.",
    "Use garment color, silhouette, material texture, and key details from image 2.",
    "Output image only: no text, no collage, no logo, no watermark, no extra people.",
    sizeHint,
    poseMode,
  ]
    .filter(Boolean)
    .join(" ");
}

export function toDataUrl(mimeType: string, buffer: Buffer): string {
  return `data:${mimeType};base64,${buffer.toString("base64")}`;
}
