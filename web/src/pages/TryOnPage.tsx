import { FormEvent, useEffect, useMemo, useState } from "react";
import axios from "axios";
import { api, getErrorMessage } from "../lib/api";
import { buildTryOnPromptPreview } from "../lib/tryonPrompt";
import { usePageMeta } from "../lib/usePageMeta";

type GarmentOption = {
  id: string;
  slug: string;
  name: string;
  imageUrl: string | null;
  category?: { slug?: string; name?: string };
  tryOn?: {
    supported: boolean;
    garmentType: "upper_body" | "suit" | "outerwear" | "lower_body" | "dress" | "footwear" | "accessory" | "unknown";
    reason: string | null;
    demoImageUrl: string | null;
    recommendedSizeHint: string | null;
    recommendedPoseMode: "front" | "three-quarter" | "side" | null;
    promptFocus: string[];
    presetLabel: string | null;
  };
};

type TryOnJob = {
  id?: string;
  jobId: string;
  status: "queued" | "processing" | "done" | "failed";
  previewUrl?: string | null;
  error?: string | null;
  inputImageUrl?: string | null;
  inputAssetId?: string | null;
  garmentImageUrl?: string | null;
  garmentAssetId?: string | null;
  garmentLabel?: string | null;
  poseMode?: string | null;
  sizeHint?: string | null;
  garment?: {
    id: string;
    name: string;
    slug: string;
  } | null;
  createdAt?: string;
  updatedAt?: string;
  estimatedWaitSec?: number | null;
  queueAhead?: number | null;
  providerMeta?: Record<string, any> | null;
};

type TryOnProviderStatus = {
  ready: boolean;
  provider: string;
  reason?: string;
  checkedAt?: string;
};

type ParsedTryOnError = {
  message: string;
  hints: string[];
};
type TryOnGarmentType = NonNullable<GarmentOption["tryOn"]>["garmentType"];

type ImageMeta = {
  width: number;
  height: number;
  source: "upload" | "url";
};

type ImagePrecheck = {
  ok: boolean;
  summary: string;
  hints: string[];
};

const DEMO_MODEL_ASSET_URL = "/demo/tryon/models/mens-studio-front.jpg";

function normalizeTryOnJob(raw: any): TryOnJob | null {
  if (!raw) return null;
  return {
    id: raw.id,
    jobId: raw.jobId || raw.id,
    status: raw.status,
    previewUrl: raw.previewUrl ?? raw.resultPreviewUrl ?? null,
    error: raw.error ?? raw.errorMessage ?? null,
    inputImageUrl: raw.inputImageUrl ?? null,
    inputAssetId: raw.inputAssetId ?? null,
    garmentImageUrl: raw.garmentImageUrl ?? null,
    garmentAssetId: raw.garmentAssetId ?? null,
    garmentLabel: raw.garmentLabel ?? null,
    poseMode: raw.poseMode ?? null,
    sizeHint: raw.sizeHint ?? null,
    garment: raw.garment ?? null,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    estimatedWaitSec: typeof raw.estimatedWaitSec === "number" ? raw.estimatedWaitSec : null,
    queueAhead: typeof raw.queueAhead === "number" ? raw.queueAhead : null,
    providerMeta: raw.providerMeta ?? null,
  };
}

function statusLabel(status: TryOnJob["status"]): string {
  if (status === "queued") return "Queued";
  if (status === "processing") return "Processing";
  if (status === "done") return "Done";
  return "Failed";
}

function shortJobId(jobId: string): string {
  return jobId.length > 10 ? `${jobId.slice(0, 6)}...${jobId.slice(-4)}` : jobId;
}

function garmentModeLabel(
  garmentType: "upper_body" | "suit" | "outerwear" | "lower_body" | "dress" | "footwear" | "accessory" | "unknown",
): string {
  if (garmentType === "suit") return "Tailored suit-jacket transfer";
  if (garmentType === "outerwear") return "Outerwear layer transfer";
  if (garmentType === "lower_body") return "Lower-body garment transfer";
  if (garmentType === "dress") return "Dress full-outfit transfer";
  if (garmentType === "upper_body") return "Upper-body garment transfer";
  return "General garment transfer";
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDuration(totalSeconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(safeSeconds / 60);
  const seconds = safeSeconds % 60;
  if (minutes <= 0) {
    return `${seconds}s`;
  }
  return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
}

async function readImageDimensionsFromBlob(blob: Blob): Promise<{ width: number; height: number }> {
  const objectUrl = URL.createObjectURL(blob);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Could not decode image."));
      img.src = objectUrl;
    });
    return { width: image.naturalWidth, height: image.naturalHeight };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function requiredUserPhotoMinHeight(
  garmentType: "upper_body" | "suit" | "outerwear" | "lower_body" | "dress" | "footwear" | "accessory" | "unknown",
): number {
  if (garmentType === "lower_body" || garmentType === "dress" || garmentType === "suit") {
    return 520;
  }
  return 420;
}

function evaluateUserPhotoPrecheck(input: {
  meta: ImageMeta | null;
  garmentType: TryOnGarmentType;
}): ImagePrecheck | null {
  if (!input.meta) return null;
  const { width, height } = input.meta;
  const ratio = width / Math.max(1, height);
  const hints: string[] = [];
  let ok = true;

  if (width < 300 || height < 420) {
    ok = false;
    hints.push("Increase resolution to at least 300x420.");
  }
  if (ratio < 0.3 || ratio > 1.05) {
    ok = false;
    hints.push("Use a vertical portrait-like framing (not ultra-wide).");
  }
  if ((input.garmentType === "lower_body" || input.garmentType === "dress" || input.garmentType === "suit") && height < 520) {
    ok = false;
    hints.push("For suit/lower/dress, use a taller full-body photo.");
  }

  if (ok) {
    hints.push("Photo shape looks compatible with current garment mode.");
  } else {
    hints.push("Keep subject centered with clear head-to-ankle visibility.");
  }

  return {
    ok,
    summary: `Detected: ${width} x ${height}`,
    hints,
  };
}

function evaluateGarmentPrecheck(input: {
  meta: ImageMeta | null;
  garmentType: TryOnGarmentType;
}): ImagePrecheck | null {
  if (!input.meta) return null;
  const { width, height } = input.meta;
  const hints: string[] = [];
  let ok = true;

  if (width < 260 || height < 260) {
    ok = false;
    hints.push("Use a larger garment image (at least 260x260).");
  }
  if (input.garmentType === "dress" && height < Math.floor(width * 1.15)) {
    ok = false;
    hints.push("Dress reference should be a taller vertical silhouette.");
  }

  if (ok) {
    hints.push("Garment image looks usable for current mode.");
  } else {
    hints.push("Use a clean single-item garment photo (avoid tiny thumbnails).");
  }

  return {
    ok,
    summary: `Detected: ${width} x ${height}`,
    hints,
  };
}

function buildTryOnError(error: unknown): ParsedTryOnError {
  const fallbackMessage = getErrorMessage(error);
  const hints: string[] = [];
  let message = fallbackMessage;
  let code = "";
  let details: any = null;
  let retryAfter = "";

  if (axios.isAxiosError(error)) {
    const payload = (error.response?.data || {}) as any;
    code = String(payload?.code || "").trim();
    details = payload?.data || null;
    retryAfter = String(error.response?.headers?.["retry-after"] || "").trim();
    if (typeof payload?.error === "string" && payload.error.trim()) {
      message = payload.error.trim();
    }
  }

  if (code === "TRYON_INPUT_TOO_SMALL") {
    hints.push("Upload a clearer portrait photo, preferably >= 720x1080.");
    hints.push("Keep the full person visible with enough margins around head and legs.");
  } else if (code === "TRYON_INPUT_ASPECT_UNSUPPORTED") {
    hints.push("Use a vertical portrait image (roughly 3:4 to 2:3).");
    hints.push("Avoid very wide crops or close-up selfies.");
  } else if (code === "TRYON_FULL_BODY_REQUIRED") {
    hints.push("For suit/lower-body/dress, use a full-body standing photo.");
    hints.push("Make sure waist, hips, knees, and ankles are visible.");
  } else if (code === "TRYON_GARMENT_TOO_SMALL") {
    hints.push("Use a high-resolution garment image with the full item visible.");
    hints.push("Avoid tiny thumbnails from listing pages.");
  } else if (code === "TRYON_GARMENT_SHAPE_UNSUPPORTED") {
    hints.push("For dresses, use a long vertical image showing full silhouette/hemline.");
    hints.push("Avoid flat-lay crops that cut off top or bottom.");
  } else if (code === "TRYON_QUEUE_BUSY") {
    const eta = typeof details?.estimatedWaitSec === "number" ? details.estimatedWaitSec : null;
    hints.push(eta ? `Queue is busy. Estimated retry in about ${formatDuration(eta)}.` : "Queue is busy. Retry after a short wait.");
    hints.push("Try again with one job at a time to reduce waiting.");
  } else if (code === "TRYON_USER_ACTIVE_LIMIT") {
    hints.push("You already have too many running try-on jobs.");
    hints.push("Wait until one job is done, then create a new one.");
  } else if (code === "TRYON_COOLDOWN_ACTIVE") {
    hints.push("Please wait a few seconds before creating another guest job.");
  } else if (code === "RATE_LIMIT_EXCEEDED") {
    hints.push(retryAfter ? `Rate-limited. Retry after ~${retryAfter}s.` : "Rate-limited. Please retry after a short wait.");
  } else if (code === "TRYON_PROVIDER_UNAVAILABLE") {
    hints.push("Provider session is unstable. Refresh provider and retry.");
    hints.push("If issue persists, run fewer concurrent jobs.");
  }

  if (details && typeof details.width === "number" && typeof details.height === "number") {
    hints.push(`Detected image size: ${details.width} x ${details.height}.`);
  }
  if (details && typeof details.garmentType === "string" && details.garmentType) {
    hints.push(`Current garment type: ${details.garmentType}.`);
  }

  return {
    message,
    hints: Array.from(new Set(hints)),
  };
}

export function TryOnPage() {
  usePageMeta({
    title: "Virtual Try-on",
    description: "Upload your photo and preview garment fit using ModernFashion try-on workflow.",
  });

  const [garments, setGarments] = useState<GarmentOption[]>([]);
  const [form, setForm] = useState({ garmentId: "", sizeHint: "", poseMode: "front" });
  const [job, setJob] = useState<TryOnJob | null>(null);
  const [history, setHistory] = useState<TryOnJob[]>([]);
  const [message, setMessage] = useState("");
  const [messageTone, setMessageTone] = useState<"info" | "error">("info");
  const [messageHints, setMessageHints] = useState<string[]>([]);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [localPreviewUrl, setLocalPreviewUrl] = useState("");
  const [userPhotoMeta, setUserPhotoMeta] = useState<ImageMeta | null>(null);
  const [userPhotoScaleFactor, setUserPhotoScaleFactor] = useState(2);
  const [isScalingPhoto, setIsScalingPhoto] = useState(false);
  const [photoUrl, setPhotoUrl] = useState("");
  const [isImportingUrl, setIsImportingUrl] = useState(false);
  const [importedAssetId, setImportedAssetId] = useState("");
  const [importedPreviewUrl, setImportedPreviewUrl] = useState("");
  const [garmentUrl, setGarmentUrl] = useState("");
  const [isImportingGarmentUrl, setIsImportingGarmentUrl] = useState(false);
  const [importedGarmentAssetId, setImportedGarmentAssetId] = useState("");
  const [importedGarmentPreviewUrl, setImportedGarmentPreviewUrl] = useState("");
  const [customGarmentMeta, setCustomGarmentMeta] = useState<ImageMeta | null>(null);
  const [customGarmentLabel, setCustomGarmentLabel] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [providerStatus, setProviderStatus] = useState<TryOnProviderStatus | null>(null);
  const [isCheckingProvider, setIsCheckingProvider] = useState(true);
  const [waitClockMs, setWaitClockMs] = useState(Date.now());

  const selectedGarment = useMemo(
    () => garments.find((item) => item.id === form.garmentId) || null,
    [garments, form.garmentId],
  );
  const supportedGarments = useMemo(() => garments.filter((item) => item.tryOn?.supported), [garments]);
  const activePromptPreview = useMemo(
    () =>
      buildTryOnPromptPreview({
        garmentName: selectedGarment?.name || customGarmentLabel || "custom garment",
        garmentType: selectedGarment?.tryOn?.garmentType || "upper_body",
        sizeHint: form.sizeHint,
        poseMode: form.poseMode,
        promptFocus: selectedGarment?.tryOn?.promptFocus || [],
      }),
    [customGarmentLabel, form.poseMode, form.sizeHint, selectedGarment],
  );
  const providerUnavailableReason =
    !isCheckingProvider && providerStatus && !providerStatus.ready
      ? providerStatus.reason || "Try-on provider is temporarily unavailable."
      : "";
  const effectiveGarmentType = selectedGarment?.tryOn?.garmentType || "upper_body";
  const userPhotoPrecheck = useMemo(
    () => evaluateUserPhotoPrecheck({ meta: userPhotoMeta, garmentType: effectiveGarmentType }),
    [userPhotoMeta, effectiveGarmentType],
  );
  const customGarmentPrecheck = useMemo(
    () =>
      importedGarmentAssetId
        ? evaluateGarmentPrecheck({
            meta: customGarmentMeta,
            garmentType: effectiveGarmentType,
          })
        : null,
    [importedGarmentAssetId, customGarmentMeta, effectiveGarmentType],
  );
  const hasBlockingPrecheck = (userPhotoPrecheck && !userPhotoPrecheck.ok) || (customGarmentPrecheck && !customGarmentPrecheck.ok);
  const canSubmit = !isSubmitting && !isCheckingProvider && (!providerStatus || providerStatus.ready) && !hasBlockingPrecheck;
  const canOfferPhotoUpscale =
    Boolean(userPhotoMeta) &&
    Boolean(userPhotoPrecheck && !userPhotoPrecheck.ok) &&
    userPhotoMeta!.width < 300 &&
    userPhotoMeta!.height < requiredUserPhotoMinHeight(effectiveGarmentType);

  async function loadProviderStatus(force = false) {
    setIsCheckingProvider(true);
    try {
      const res = await api.get("/tryon/provider-status", {
        params: force ? { refresh: "1" } : undefined,
      });
      setProviderStatus((res.data?.data || null) as TryOnProviderStatus | null);
    } catch {
      setProviderStatus({
        ready: false,
        provider: "unknown",
        reason: "Could not verify try-on provider status.",
      });
    } finally {
      setIsCheckingProvider(false);
    }
  }

  async function loadHistory() {
    try {
      const res = await api.get("/tryon/me/tryon-jobs");
      const jobs = Array.isArray(res.data?.data) ? res.data.data.map(normalizeTryOnJob).filter(Boolean) : [];
      setHistory(jobs as TryOnJob[]);
    } catch {
      setHistory([]);
    }
  }

  useEffect(() => {
    void api
      .get("/products", { params: { limit: 50 } })
      .then((res) => {
        const items = res.data?.data?.items || [];
        setGarments(items);
        if (!form.garmentId) {
          const firstSupported = items.find((item: GarmentOption) => item.tryOn?.supported);
          if (firstSupported) {
            setForm((state) => ({
              ...state,
              garmentId: firstSupported.id,
              sizeHint: firstSupported.tryOn?.recommendedSizeHint || state.sizeHint,
              poseMode: firstSupported.tryOn?.recommendedPoseMode || state.poseMode,
            }));
          }
        }
      })
      .catch(() => setGarments([]));

    void loadHistory();
    void loadProviderStatus();
  }, []);

  useEffect(() => {
    const timer = setInterval(() => {
      void loadProviderStatus();
    }, 20000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!selectedFile) {
      setLocalPreviewUrl("");
      if (!importedAssetId) {
        setUserPhotoMeta(null);
      }
      return;
    }
    let cancelled = false;
    const nextUrl = URL.createObjectURL(selectedFile);
    setLocalPreviewUrl(nextUrl);
    void readImageDimensionsFromBlob(selectedFile)
      .then((meta) => {
        if (cancelled) return;
        setUserPhotoMeta({ ...meta, source: "upload" });
      })
      .catch(() => {
        if (cancelled) return;
        setUserPhotoMeta(null);
      });
    return () => {
      cancelled = true;
      URL.revokeObjectURL(nextUrl);
    };
  }, [selectedFile, importedAssetId]);

  useEffect(() => {
    return () => {
      if (importedPreviewUrl) {
        URL.revokeObjectURL(importedPreviewUrl);
      }
      if (importedGarmentPreviewUrl) {
        URL.revokeObjectURL(importedGarmentPreviewUrl);
      }
    };
  }, [importedPreviewUrl, importedGarmentPreviewUrl]);

  useEffect(() => {
    if (!selectedFile) return;
    setImportedAssetId("");
    setUserPhotoMeta(null);
    if (importedPreviewUrl) {
      URL.revokeObjectURL(importedPreviewUrl);
      setImportedPreviewUrl("");
    }
  }, [selectedFile]);

  useEffect(() => {
    if (!form.garmentId) return;
    if (importedGarmentPreviewUrl) {
      URL.revokeObjectURL(importedGarmentPreviewUrl);
      setImportedGarmentPreviewUrl("");
    }
    setImportedGarmentAssetId("");
    setCustomGarmentMeta(null);
    setCustomGarmentLabel("");
  }, [form.garmentId]);

  useEffect(() => {
    if (!job?.jobId) return;
    if (job.status === "done" || job.status === "failed") return;

    const timer = setInterval(() => {
      void api
        .get(`/tryon/jobs/${job.jobId}`)
        .then((res) => {
          const next = normalizeTryOnJob(res.data?.data);
          setJob((prev) => {
            if (!next) {
              return prev;
            }
            return {
              ...prev,
              ...next,
              createdAt: next.createdAt || prev?.createdAt,
              estimatedWaitSec: next.estimatedWaitSec ?? prev?.estimatedWaitSec ?? null,
              queueAhead: next.queueAhead ?? prev?.queueAhead ?? null,
            };
          });
        })
        .catch(() => undefined);
    }, 1200);

    return () => clearInterval(timer);
  }, [job]);

  useEffect(() => {
    if (!job || (job.status !== "queued" && job.status !== "processing")) {
      return;
    }
    const timer = setInterval(() => setWaitClockMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [job?.status, job?.jobId]);

  const waitingEstimateSec = useMemo(() => {
    if (!job || (job.status !== "queued" && job.status !== "processing")) {
      return 0;
    }
    if (typeof job.estimatedWaitSec === "number" && job.estimatedWaitSec > 0) {
      return job.estimatedWaitSec;
    }
    return job.status === "processing" ? 50 : 85;
  }, [job?.estimatedWaitSec, job?.status, job?.jobId]);

  const waitingElapsedSec = useMemo(() => {
    if (!job?.createdAt) {
      return 0;
    }
    const createdMs = new Date(job.createdAt).getTime();
    if (!Number.isFinite(createdMs) || createdMs <= 0) {
      return 0;
    }
    return Math.max(0, Math.floor((waitClockMs - createdMs) / 1000));
  }, [job?.createdAt, waitClockMs]);

  const waitingRemainingSec = useMemo(() => {
    if (!job || (job.status !== "queued" && job.status !== "processing")) {
      return 0;
    }
    return Math.max(0, waitingEstimateSec - waitingElapsedSec);
  }, [job?.status, waitingEstimateSec, waitingElapsedSec]);

  const waitingProgressPct = useMemo(() => {
    if (!job || (job.status !== "queued" && job.status !== "processing")) {
      return 100;
    }
    if (waitingEstimateSec <= 0) {
      return 20;
    }
    const pct = (waitingElapsedSec / waitingEstimateSec) * 100;
    return Math.min(96, Math.max(8, pct));
  }, [job?.status, waitingEstimateSec, waitingElapsedSec]);

  useEffect(() => {
    if (!job) return;
    if (job.status !== "done" && job.status !== "failed") return;
    void loadHistory();
  }, [job?.status]);

  async function loadDemoPreset(garment: GarmentOption) {
    try {
      setMessage("");
      setMessageTone("info");
      const response = await fetch(DEMO_MODEL_ASSET_URL);
      if (!response.ok) {
        throw new Error("Could not load the demo model image.");
      }
      const blob = await response.blob();
      const file = new File([blob], "mens-studio-front.jpg", { type: blob.type || "image/jpeg" });
      setSelectedFile(file);
      setForm((state) => ({
        ...state,
        garmentId: garment.id,
        sizeHint: garment.tryOn?.recommendedSizeHint || state.sizeHint,
        poseMode: garment.tryOn?.recommendedPoseMode || state.poseMode,
      }));
      setMessage(`Loaded demo preset: ${garment.tryOn?.presetLabel || garment.name}`);
    } catch (error) {
      setMessage(getErrorMessage(error));
      setMessageTone("error");
    }
  }

  async function importPhotoFromUrl() {
    const url = photoUrl.trim();
    if (!url) {
      setMessage("Please enter a photo/product URL first.");
      setMessageTone("error");
      return;
    }

    setMessage("");
    setMessageTone("info");
    setMessageHints([]);
    setIsImportingUrl(true);
    try {
      const importRes = await api.post("/tryon/uploads/from-url", { url });
      const assetId = importRes.data?.data?.assetId;
      if (!assetId) {
        throw new Error("URL import succeeded but assetId is missing.");
      }

      const previewRes = await api.get(`/tryon/uploads/${assetId}`, {
        responseType: "blob",
      });
      const previewObjectUrl = URL.createObjectURL(previewRes.data as Blob);
      const dimensions = await readImageDimensionsFromBlob(previewRes.data as Blob);

      if (importedPreviewUrl) {
        URL.revokeObjectURL(importedPreviewUrl);
      }

      setSelectedFile(null);
      setImportedAssetId(assetId);
      setImportedPreviewUrl(previewObjectUrl);
      setUserPhotoMeta({ ...dimensions, source: "url" });

      const resolvedImageUrl = importRes.data?.data?.resolvedImageUrl || "";
      if (resolvedImageUrl && resolvedImageUrl !== url) {
        setMessage(`Imported image from product page successfully: ${resolvedImageUrl}`);
      } else {
        setMessage("Imported image from URL successfully.");
      }
      setMessageTone("info");
      setMessageHints([]);
    } catch (error) {
      const parsed = buildTryOnError(error);
      setMessage(parsed.message);
      setMessageTone("error");
      setMessageHints(parsed.hints);
    } finally {
      setIsImportingUrl(false);
    }
  }

  async function importGarmentFromUrl() {
    const url = garmentUrl.trim();
    if (!url) {
      setMessage("Please enter garment image/product URL first.");
      setMessageTone("error");
      return;
    }

    setMessage("");
    setMessageTone("info");
    setMessageHints([]);
    setIsImportingGarmentUrl(true);
    try {
      const importRes = await api.post("/tryon/uploads/from-url", { url });
      const assetId = importRes.data?.data?.assetId;
      if (!assetId) {
        throw new Error("Garment URL import succeeded but assetId is missing.");
      }

      const previewRes = await api.get(`/tryon/uploads/${assetId}`, {
        responseType: "blob",
      });
      const previewObjectUrl = URL.createObjectURL(previewRes.data as Blob);
      const dimensions = await readImageDimensionsFromBlob(previewRes.data as Blob);

      if (importedGarmentPreviewUrl) {
        URL.revokeObjectURL(importedGarmentPreviewUrl);
      }

      setForm((state) => ({ ...state, garmentId: "" }));
      setImportedGarmentAssetId(assetId);
      setImportedGarmentPreviewUrl(previewObjectUrl);
      setCustomGarmentMeta({ ...dimensions, source: "url" });
      if (!customGarmentLabel) {
        setCustomGarmentLabel("Custom garment");
      }

      const resolvedImageUrl = importRes.data?.data?.resolvedImageUrl || "";
      if (resolvedImageUrl && resolvedImageUrl !== url) {
        setMessage(`Imported garment image from product page: ${resolvedImageUrl}`);
      } else {
        setMessage("Imported garment image from URL successfully.");
      }
      setMessageTone("info");
      setMessageHints([]);
    } catch (error) {
      const parsed = buildTryOnError(error);
      setMessage(parsed.message);
      setMessageTone("error");
      setMessageHints(parsed.hints);
    } finally {
      setIsImportingGarmentUrl(false);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setMessage("");
    setMessageTone("info");
    setMessageHints([]);

    if (!selectedFile && !importedAssetId) {
      setMessage("Please upload a portrait photo or import from URL first.");
      setMessageTone("error");
      setMessageHints(["Use a full-body or half-body portrait photo in JPG/PNG/WebP."]);
      return;
    }
    if (isCheckingProvider) {
      setMessage("Checking try-on provider status. Please try again in a moment.");
      setMessageTone("error");
      setMessageHints([]);
      return;
    }
    if (providerStatus && !providerStatus.ready) {
      setMessage(providerUnavailableReason);
      setMessageTone("error");
      setMessageHints(["Click 'Refresh provider' and retry."]);
      return;
    }
    if (!form.garmentId && !importedGarmentAssetId) {
      setMessage("Please select a garment or import a custom garment image first.");
      setMessageTone("error");
      setMessageHints(["Choose a catalog garment or import a custom garment image URL."]);
      return;
    }
    if (hasBlockingPrecheck) {
      setMessage("Input image does not meet try-on requirements yet.");
      setMessageTone("error");
      const hints = [
        ...(userPhotoPrecheck?.ok === false ? userPhotoPrecheck.hints : []),
        ...(customGarmentPrecheck?.ok === false ? customGarmentPrecheck.hints : []),
      ];
      setMessageHints(Array.from(new Set(hints)));
      return;
    }

    setIsSubmitting(true);
    try {
      let assetId = importedAssetId;

      if (!assetId) {
        const file = selectedFile;
        if (!file) {
          throw new Error("Photo upload is missing.");
        }
        const uploadData = new FormData();
        uploadData.append("file", file);

        const uploadRes = await api.post("/tryon/uploads", uploadData, {
          headers: {
            "Content-Type": "multipart/form-data",
          },
        });

        assetId = uploadRes.data?.data?.assetId;
        if (!assetId) {
          throw new Error("Upload succeeded but assetId is missing.");
        }
      }

      const payload: Record<string, unknown> = {
        userImageAssetId: assetId,
        sizeHint: form.sizeHint,
        poseMode: form.poseMode,
      };
      if (importedGarmentAssetId) {
        payload.garmentImageAssetId = importedGarmentAssetId;
        payload.garmentLabel = customGarmentLabel || selectedGarment?.name || "Custom garment";
      } else {
        payload.garmentId = form.garmentId;
      }

      const createRes = await api.post("/tryon/jobs", payload);
      setJob(normalizeTryOnJob(createRes.data?.data));
      setMessageHints([]);
    } catch (error) {
      const parsed = buildTryOnError(error);
      setMessage(parsed.message);
      setMessageTone("error");
      setMessageHints(parsed.hints);
    } finally {
      setIsSubmitting(false);
    }
  }

  async function upscaleUserPhoto(mode: "minimum" | "factor") {
    const sourceFile = selectedFile;
    if (!sourceFile || !userPhotoMeta) {
      setMessage("Please select a local photo file first to apply scaling.");
      setMessageTone("error");
      setMessageHints([]);
      return;
    }

    setIsScalingPhoto(true);
    try {
      const minHeight = requiredUserPhotoMinHeight(effectiveGarmentType);
      const minScale = Math.max(300 / Math.max(1, userPhotoMeta.width), minHeight / Math.max(1, userPhotoMeta.height), 1);
      const scale = mode === "minimum" ? minScale : Math.max(minScale, userPhotoScaleFactor);
      const targetWidth = Math.max(300, Math.round(userPhotoMeta.width * scale));
      const targetHeight = Math.max(minHeight, Math.round(userPhotoMeta.height * scale));

      const sourceUrl = URL.createObjectURL(sourceFile);
      const image = await new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error("Could not decode the source photo for scaling."));
        img.src = sourceUrl;
      });
      URL.revokeObjectURL(sourceUrl);

      const canvas = document.createElement("canvas");
      canvas.width = targetWidth;
      canvas.height = targetHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        throw new Error("Canvas is unavailable for scaling.");
      }
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(image, 0, 0, targetWidth, targetHeight);

      const scaledBlob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((blob) => {
          if (!blob) {
            reject(new Error("Could not export scaled image."));
            return;
          }
          resolve(blob);
        }, "image/jpeg", 0.92);
      });

      const baseName = sourceFile.name.replace(/\.[^/.]+$/, "") || "portrait";
      const scaledFile = new File([scaledBlob], `${baseName}-scaled-${targetWidth}x${targetHeight}.jpg`, {
        type: "image/jpeg",
      });
      setSelectedFile(scaledFile);
      setMessage(`Photo scaled successfully to ${targetWidth} x ${targetHeight}.`);
      setMessageTone("info");
      setMessageHints([]);
    } catch (error) {
      setMessage(getErrorMessage(error));
      setMessageTone("error");
    } finally {
      setIsScalingPhoto(false);
    }
  }

  return (
    <div className="mf-page mf-tryon-page">
      <section className="mf-panel mf-tryon-intro">
        <h1>Virtual Try-on</h1>
        <p>
          Upload a clean portrait photo or import from product/photo URL, select a supported garment (tops, suits,
          outerwear, trousers, dresses), and run a contained Gemini-assisted try-on session. All URL inputs are
          converted to protected uploads before processing.
        </p>
        <div className="mf-tryon-note-row">
          <span
            className={`mf-status ${
              isCheckingProvider ? "is-processing" : providerStatus?.ready ? "is-done" : "is-failed"
            }`}
          >
            {isCheckingProvider ? "Checking provider" : providerStatus?.ready ? "Provider ready" : "Provider unavailable"}
          </span>
          <span className="mf-status is-done">Protected upload flow</span>
          <span className="mf-status is-processing">Guest anti-abuse enabled</span>
          <span className="mf-status is-queued">Upper/lower/suit beta</span>
          <button className="mf-btn-ghost" type="button" onClick={() => void loadProviderStatus(true)} disabled={isCheckingProvider}>
            {isCheckingProvider ? "Checking..." : "Refresh provider"}
          </button>
        </div>
        {providerUnavailableReason ? <p className="mf-tryon-message is-error">{providerUnavailableReason}</p> : null}
      </section>

      <section className="mf-panel mf-tryon-preset-panel">
        <div className="mf-section-head">
          <div>
            <h2>Demo Presets</h2>
            <p className="mf-form-help">Load a clean studio model and a garment reference prepared specifically for this beta.</p>
          </div>
        </div>
        <div className="mf-tryon-preset-grid">
          {supportedGarments.map((garment) => (
            <article key={garment.id} className="mf-tryon-preset-card">
              <div className="mf-tryon-preset-media">
                <img
                  src={garment.tryOn?.demoImageUrl || garment.imageUrl || ""}
                  alt={garment.name}
                  loading="lazy"
                  decoding="async"
                />
              </div>
              <div className="mf-tryon-preset-body">
                <strong>{garment.tryOn?.presetLabel || garment.name}</strong>
                <p>{garment.name}</p>
                <span className="mf-form-help">{garmentModeLabel(garment.tryOn?.garmentType || "unknown")}</span>
                <button className="mf-btn-ghost" type="button" onClick={() => void loadDemoPreset(garment)}>
                  Load preset
                </button>
              </div>
            </article>
          ))}
        </div>
      </section>

      <div className="mf-tryon-layout">
        <form className="mf-form mf-panel mf-tryon-form" onSubmit={submit}>
          <h2>Create Try-on Job</h2>

          <label>
            User photo URL (optional)
            <div className="mf-tryon-url-row">
              <input
                value={photoUrl}
                onChange={(e) => setPhotoUrl(e.target.value)}
                placeholder="https://... (direct image or product page URL)"
              />
              <button className="mf-btn-ghost" type="button" onClick={() => void importPhotoFromUrl()} disabled={isImportingUrl}>
                {isImportingUrl ? "Importing..." : "Import from URL"}
              </button>
            </div>
            <small className="mf-form-help">
              Supports direct image URLs and product page URLs. We auto-extract the main image from page metadata when needed.
            </small>
          </label>

          <label>
            Portrait photo
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
              required={!importedAssetId}
            />
            <small className="mf-form-help">Accepted: JPG, PNG, WebP. Keep it under 8 MB.</small>
          </label>

          {selectedFile ? (
            <div className="mf-upload-meta">
              <span>{selectedFile.name}</span>
              <span>{formatBytes(selectedFile.size)}</span>
            </div>
          ) : null}

          {importedAssetId && !selectedFile ? (
            <div className="mf-upload-meta">
              <span>Imported from URL</span>
              <span>Asset ready</span>
            </div>
          ) : null}

          {userPhotoPrecheck ? (
            <div className={`mf-tryon-precheck ${userPhotoPrecheck.ok ? "is-ok" : "is-error"}`}>
              <strong>
                Photo precheck {userPhotoMeta?.source === "url" ? "(URL import)" : "(Upload)"}:{" "}
                {userPhotoPrecheck.ok ? "compatible" : "needs adjustment"}
              </strong>
              <p>{userPhotoPrecheck.summary}</p>
              <ul>
                {userPhotoPrecheck.hints.map((hint, index) => (
                  <li key={`${hint}-${index}`}>{hint}</li>
                ))}
              </ul>
              {canOfferPhotoUpscale ? (
                <div className="mf-tryon-scale-tools">
                  <p>Auto-fix available: upscale this photo before submit.</p>
                  <div className="mf-tryon-scale-row">
                    <button
                      className="mf-btn-ghost"
                      type="button"
                      onClick={() => void upscaleUserPhoto("minimum")}
                      disabled={isScalingPhoto}
                    >
                      {isScalingPhoto ? "Scaling..." : "Auto scale to minimum"}
                    </button>
                    <label>
                      Scale factor
                      <input
                        type="number"
                        min={1.2}
                        max={4}
                        step={0.1}
                        value={userPhotoScaleFactor}
                        onChange={(e) => setUserPhotoScaleFactor(Number(e.target.value) || 2)}
                      />
                    </label>
                    <button
                      className="mf-btn-ghost"
                      type="button"
                      onClick={() => void upscaleUserPhoto("factor")}
                      disabled={isScalingPhoto}
                    >
                      {isScalingPhoto ? "Scaling..." : "Scale by factor"}
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          <label>
            Garment
            <select
              value={form.garmentId}
              onChange={(e) => {
                setForm((s) => ({ ...s, garmentId: e.target.value }));
              }}
            >
              <option value="">Select supported garment</option>
              {supportedGarments.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
            <small className="mf-form-help">
              Choose catalog garment or leave empty and import custom garment URL below.
            </small>
          </label>

          <label>
            Custom garment URL (optional override)
            <div className="mf-tryon-url-row">
              <input
                value={garmentUrl}
                onChange={(e) => setGarmentUrl(e.target.value)}
                placeholder="https://... (garment image or product page URL)"
              />
              <button
                className="mf-btn-ghost"
                type="button"
                onClick={() => void importGarmentFromUrl()}
                disabled={isImportingGarmentUrl}
              >
                {isImportingGarmentUrl ? "Importing..." : "Import garment"}
              </button>
            </div>
            <small className="mf-form-help">
              If imported, this custom garment image overrides catalog garment for the try-on run.
            </small>
          </label>

          {importedGarmentAssetId ? (
            <div className="mf-upload-meta">
              <span>Custom garment imported</span>
              <span>Asset ready</span>
            </div>
          ) : null}

          {customGarmentPrecheck ? (
            <div className={`mf-tryon-precheck ${customGarmentPrecheck.ok ? "is-ok" : "is-error"}`}>
              <strong>Garment precheck: {customGarmentPrecheck.ok ? "compatible" : "needs adjustment"}</strong>
              <p>{customGarmentPrecheck.summary}</p>
              <ul>
                {customGarmentPrecheck.hints.map((hint, index) => (
                  <li key={`${hint}-${index}`}>{hint}</li>
                ))}
              </ul>
            </div>
          ) : null}

          {importedGarmentAssetId ? (
            <label>
              Custom garment label
              <input
                value={customGarmentLabel}
                onChange={(e) => setCustomGarmentLabel(e.target.value)}
                placeholder="e.g. Linen trench coat"
              />
            </label>
          ) : null}

          <label>
            Size hint
            <input
              value={form.sizeHint}
              onChange={(e) => setForm((s) => ({ ...s, sizeHint: e.target.value }))}
              placeholder="S / M / L / XL"
            />
          </label>

          <label>
            Pose mode
            <select value={form.poseMode} onChange={(e) => setForm((s) => ({ ...s, poseMode: e.target.value }))}>
              <option value="front">Front</option>
              <option value="three-quarter">Three-quarter</option>
              <option value="side">Side</option>
            </select>
          </label>

          <div className="mf-tryon-form-actions">
            <button className="mf-btn" type="submit" disabled={!canSubmit}>
              {isCheckingProvider
                ? "Checking provider..."
                : isSubmitting
                  ? "Uploading + starting..."
                  : "Start try-on job"}
            </button>
            <button
              className="mf-btn-ghost"
              type="button"
              onClick={() => {
                setSelectedFile(null);
                setImportedAssetId("");
                setUserPhotoMeta(null);
                if (importedPreviewUrl) {
                  URL.revokeObjectURL(importedPreviewUrl);
                  setImportedPreviewUrl("");
                }
                setMessage("");
              }}
            >
              Clear photo
            </button>
            <button
              className="mf-btn-ghost"
              type="button"
              onClick={() => {
                setForm((state) => ({ ...state, garmentId: "" }));
                setImportedGarmentAssetId("");
                setCustomGarmentMeta(null);
                if (importedGarmentPreviewUrl) {
                  URL.revokeObjectURL(importedGarmentPreviewUrl);
                  setImportedGarmentPreviewUrl("");
                }
                setCustomGarmentLabel("");
                setMessage("");
              }}
            >
              Clear garment
            </button>
          </div>
          {!canSubmit ? (
            <small className="mf-form-help">
              {providerUnavailableReason || "Try-on submit is temporarily disabled while provider status is being checked."}
            </small>
          ) : null}
        </form>

        <section className="mf-panel mf-tryon-reference">
          <h2>Input References</h2>
          <div className="mf-tryon-reference-grid">
            <article className="mf-tryon-ref-card">
              <h3>User photo</h3>
              {localPreviewUrl || importedPreviewUrl ? (
                <img
                  src={localPreviewUrl || importedPreviewUrl}
                  alt="User reference"
                  className="mf-tryon-ref-image"
                  loading="lazy"
                  decoding="async"
                />
              ) : (
                <div className="mf-tryon-placeholder">Upload or import a portrait photo to preview it here.</div>
              )}
            </article>

            <article className="mf-tryon-ref-card">
              <h3>Garment</h3>
              {importedGarmentPreviewUrl || selectedGarment?.tryOn?.demoImageUrl || selectedGarment?.imageUrl ? (
                <img
                  src={importedGarmentPreviewUrl || selectedGarment?.tryOn?.demoImageUrl || selectedGarment?.imageUrl || ""}
                  alt={selectedGarment?.name || customGarmentLabel || "Custom garment"}
                  className="mf-tryon-ref-image"
                  loading="lazy"
                  decoding="async"
                />
              ) : (
                <div className="mf-tryon-placeholder">{selectedGarment ? selectedGarment.name : "Select a garment."}</div>
              )}
              {importedGarmentAssetId ? (
                <p className="mf-tryon-ref-name">{customGarmentLabel || "Custom garment image"}</p>
              ) : selectedGarment ? (
                <p className="mf-tryon-ref-name">{selectedGarment.name}</p>
              ) : null}
            </article>
          </div>
          <article className="mf-tryon-prompt-box">
            <div className="mf-tryon-prompt-head">
              <h3>Prompt Prepared For Gemini</h3>
              <span className="mf-form-help">This is the instruction set the demo provider will submit.</span>
            </div>
            <p>{job?.providerMeta?.prompt || activePromptPreview}</p>
          </article>
        </section>
      </div>

      {message ? <p className={`mf-tryon-message ${messageTone === "error" ? "is-error" : ""}`}>{message}</p> : null}
      {messageTone === "error" && messageHints.length > 0 ? (
        <ul className="mf-tryon-hints">
          {messageHints.map((hint, index) => (
            <li key={`${hint}-${index}`}>{hint}</li>
          ))}
        </ul>
      ) : null}

      {job ? (
        <section className="mf-panel mf-tryon-result">
          <div className="mf-tryon-result-head">
            <div>
              <h2>Try-on Result</h2>
              <p>Job {shortJobId(job.jobId)}</p>
            </div>
            <span className={`mf-status is-${job.status}`}>{statusLabel(job.status)}</span>
          </div>

          {job.status === "queued" || job.status === "processing" ? (
            <article className="mf-tryon-wait-card" aria-live="polite">
              <div className="mf-tryon-wait-head">
                <strong>{job.status === "queued" ? "Queued for rendering" : "Rendering in progress"}</strong>
                <span>ETA ~ {formatDuration(waitingRemainingSec || waitingEstimateSec)}</span>
              </div>
              <div className="mf-tryon-progress">
                <div className="mf-tryon-progress-bar" style={{ width: `${waitingProgressPct}%` }} />
              </div>
              <div className="mf-tryon-wait-meta">
                <span>Elapsed: {formatDuration(waitingElapsedSec)}</span>
                <span>
                  {waitingRemainingSec > 0
                    ? `Remaining: ${formatDuration(waitingRemainingSec)}`
                    : "Still processing. Final render may take a bit longer."}
                </span>
                {typeof job.queueAhead === "number" && job.queueAhead > 0 ? <span>Queue ahead: {job.queueAhead}</span> : null}
              </div>
            </article>
          ) : null}

          {job.previewUrl ? (
            <img src={job.previewUrl} alt="Try-on preview" className="mf-tryon-preview" loading="lazy" decoding="async" />
          ) : (
            <div className="mf-tryon-placeholder">Rendering is in progress...</div>
          )}

          <div className="mf-tryon-meta-grid">
            <div>
              <span>Garment</span>
              <strong>{job.garment?.name || job.garmentLabel || selectedGarment?.name || customGarmentLabel || "-"}</strong>
            </div>
            <div>
              <span>Size</span>
              <strong>{job.sizeHint || form.sizeHint || "Auto"}</strong>
            </div>
            <div>
              <span>Pose</span>
              <strong>{job.poseMode || form.poseMode}</strong>
            </div>
            <div>
              <span>Last update</span>
              <strong>{job.updatedAt ? new Date(job.updatedAt).toLocaleString() : "Just now"}</strong>
            </div>
          </div>

          {job.error ? <p className="mf-tryon-message is-error">{job.error}</p> : null}
        </section>
      ) : null}

      <section className="mf-panel">
        <div className="mf-section-head">
          <h2>Recent Try-on Jobs</h2>
          <button className="mf-btn-ghost" type="button" onClick={() => void loadHistory()}>
            Refresh
          </button>
        </div>

        {history.length === 0 ? (
          <p className="mf-form-help">No try-on job yet for this session.</p>
        ) : (
          <div className="mf-tryon-history">
            {history.slice(0, 8).map((item) => (
              <article key={item.jobId} className="mf-tryon-history-item">
                <div>
                  <strong>{shortJobId(item.jobId)}</strong>
                  <p>{item.garment?.name || "Garment not selected"}</p>
                </div>
                <span className={`mf-status is-${item.status}`}>{statusLabel(item.status)}</span>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
