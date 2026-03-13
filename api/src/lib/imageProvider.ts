import axios from "axios";
import { appConfig } from "../config";
import { buildPlaceholderImage } from "./helpers";

export type ImageGenerationOptions = {
  width?: number;
  height?: number;
  style?: string;
};

export type ImageGenerationResult = {
  url: string;
  metadata: Record<string, unknown>;
};

export interface ImageProvider {
  readonly name: string;
  generateFromPrompt(prompt: string, options?: ImageGenerationOptions): Promise<ImageGenerationResult>;
}

class StubProvider implements ImageProvider {
  readonly name = "stub";

  async generateFromPrompt(prompt: string, options?: ImageGenerationOptions): Promise<ImageGenerationResult> {
    const width = options?.width ?? 1024;
    const height = options?.height ?? 1365;
    return {
      url: buildPlaceholderImage(prompt, width, height),
      metadata: {
        provider: "stub",
        prompt,
        width,
        height,
      },
    };
  }
}

type AsyncInvokeResponse = {
  request_id?: string;
  status?: string;
  output?: unknown;
  error?: unknown;
};

class GradientImageProvider implements ImageProvider {
  readonly name = "gradient";

  async generateFromPrompt(prompt: string, options?: ImageGenerationOptions): Promise<ImageGenerationResult> {
    if (!appConfig.gradientApiKey) {
      throw new Error("GRADIENT_API_KEY is missing");
    }

    const input: Record<string, unknown> = {
      prompt,
    };

    const outputFormat = (options?.style || appConfig.gradientOutputFormat || "").trim();
    if (outputFormat) {
      input.output_format = outputFormat;
    }

    if (options?.width && options?.height) {
      input.image_size = toFalImageSize(options.width, options.height);
    }

    const created = await this.createAsyncInvoke(input);
    const requestId = created.request_id;
    if (!requestId) {
      throw new Error("Gradient async invoke did not return request_id");
    }

    const finalData = await this.pollUntilCompleted(requestId);
    const imageUrl = extractImageUrl(finalData);
    if (!imageUrl) {
      throw new Error("Gradient response did not include image URL");
    }

    return {
      url: imageUrl,
      metadata: {
        provider: "gradient",
        requestId,
        modelId: appConfig.gradientModelId,
        raw: finalData,
      },
    };
  }

  private async createAsyncInvoke(input: Record<string, unknown>): Promise<AsyncInvokeResponse> {
    const endpoint = `${appConfig.gradientBaseUrl.replace(/\/$/, "")}/async-invoke`;
    const payload = {
      model_id: appConfig.gradientModelId,
      input,
    };

    try {
      const response = await axios.post(endpoint, payload, {
        timeout: 30000,
        headers: this.headers(),
      });
      return response.data as AsyncInvokeResponse;
    } catch (error: any) {
      const hasOptionalFields = Object.keys(input).length > 1;
      if (!hasOptionalFields || !error?.response || error.response.status < 400 || error.response.status >= 500) {
        throw error;
      }

      const retryResponse = await axios.post(
        endpoint,
        {
          model_id: appConfig.gradientModelId,
          input: { prompt: String(input.prompt || "") },
        },
        {
          timeout: 30000,
          headers: this.headers(),
        },
      );

      return retryResponse.data as AsyncInvokeResponse;
    }
  }

  private async pollUntilCompleted(requestId: string): Promise<Record<string, unknown>> {
    const started = Date.now();
    const timeoutMs = appConfig.gradientAsyncTimeoutMs;
    const pollMs = appConfig.gradientAsyncPollMs;
    const base = appConfig.gradientBaseUrl.replace(/\/$/, "");

    while (Date.now() - started < timeoutMs) {
      const response = await axios.get(`${base}/async-invoke/${requestId}/status`, {
        timeout: 30000,
        headers: {
          Authorization: `Bearer ${appConfig.gradientApiKey}`,
        },
      });

      const data = (response.data || {}) as Record<string, unknown>;
      const status = String(data.status || "").trim().toUpperCase();

      if (status === "COMPLETED") {
        if (data.output && typeof data.output === "object") {
          return data;
        }

        const fallback = await axios.get(`${base}/async-invoke/${requestId}`, {
          timeout: 30000,
          headers: {
            Authorization: `Bearer ${appConfig.gradientApiKey}`,
          },
        });
        return (fallback.data || {}) as Record<string, unknown>;
      }

      if (status === "FAILED" || status === "CANCELLED") {
        throw new Error(`Gradient request ${requestId} ${status.toLowerCase()}`);
      }

      await sleep(pollMs);
    }

    throw new Error(`Gradient request ${requestId} timed out after ${timeoutMs}ms`);
  }

  private headers() {
    return {
      Authorization: `Bearer ${appConfig.gradientApiKey}`,
      "Content-Type": "application/json",
    };
  }
}

export function getImageProvider(): ImageProvider {
  if (!appConfig.imageGenEnabled || appConfig.imageGenProvider === "stub") {
    return new StubProvider();
  }
  return new GradientImageProvider();
}

export async function validateGradientKey(): Promise<{
  ok: boolean;
  status?: number;
  error?: string;
  requestId?: string;
  imageUrl?: string;
  modelId?: string;
}> {
  if (!appConfig.gradientApiKey) {
    return { ok: false, error: "GRADIENT_API_KEY is missing" };
  }

  try {
    const provider = new GradientImageProvider();
    const result = await provider.generateFromPrompt("A clean fashion product photo on neutral background", {
      width: 768,
      height: 1024,
    });

    const requestId = String((result.metadata.requestId as string | undefined) || "");
    return {
      ok: true,
      status: 200,
      requestId: requestId || undefined,
      imageUrl: result.url,
      modelId: appConfig.gradientModelId,
    };
  } catch (error: any) {
    return {
      ok: false,
      status: error?.response?.status,
      error: normalizeError(error),
      modelId: appConfig.gradientModelId,
    };
  }
}

function extractImageUrl(payload: Record<string, unknown>): string | undefined {
  const output = (payload.output || payload) as Record<string, unknown>;
  const images = (output.images || (output.data as unknown)) as unknown;
  if (Array.isArray(images) && images.length > 0) {
    const first = images[0] as Record<string, unknown>;
    const url = first?.url;
    if (typeof url === "string" && url.trim()) {
      return url;
    }
  }

  const directImage = output.image as Record<string, unknown> | undefined;
  if (directImage && typeof directImage.url === "string" && directImage.url.trim()) {
    return directImage.url;
  }

  const directUrl = output.url;
  if (typeof directUrl === "string" && directUrl.trim()) {
    return directUrl;
  }

  return undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function toFalImageSize(width: number, height: number): string {
  if (!width || !height) {
    return "portrait_4_3";
  }

  if (width === height) {
    return width >= 1024 ? "square_hd" : "square";
  }

  const ratio = width / height;
  if (ratio >= 1.65) {
    return "landscape_16_9";
  }
  if (ratio >= 1.1) {
    return "landscape_4_3";
  }
  if (ratio <= 0.62) {
    return "portrait_16_9";
  }
  return "portrait_4_3";
}

function normalizeError(error: any): string {
  const raw = error?.response?.data?.error ?? error?.response?.data ?? error?.message ?? "unknown_error";
  return typeof raw === "string" ? raw : JSON.stringify(raw);
}
