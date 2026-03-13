import axios from "axios";
import path from "node:path";
import { isIP } from "node:net";
import { isAllowedTryOnMimeType } from "./tryonAssets";

const MAX_HTML_BYTES = 2 * 1024 * 1024;
const MAX_CANDIDATES = 24;

type Candidate = {
  url: string;
  score: number;
};

export type ImportedTryOnImage = {
  buffer: Buffer;
  mimeType: string;
  originalName: string;
  resolvedImageUrl: string;
  sourceType: "direct_image" | "product_page";
};

export async function importTryOnImageFromUrl(inputUrl: string, maxBytes: number): Promise<ImportedTryOnImage> {
  const normalizedUrl = normalizePublicUrl(inputUrl);
  const direct = await tryFetchAsImage(normalizedUrl, maxBytes);
  if (direct) {
    return {
      buffer: direct.buffer,
      mimeType: direct.mimeType,
      originalName: filenameFromUrl(normalizedUrl, direct.mimeType),
      resolvedImageUrl: normalizedUrl,
      sourceType: "direct_image",
    };
  }

  const html = await fetchHtml(normalizedUrl);
  const candidates = collectImageCandidates(html, normalizedUrl);
  for (const candidate of candidates) {
    const fetched = await tryFetchAsImage(candidate.url, maxBytes).catch(() => null);
    if (!fetched) {
      continue;
    }
    return {
      buffer: fetched.buffer,
      mimeType: fetched.mimeType,
      originalName: filenameFromUrl(candidate.url, fetched.mimeType),
      resolvedImageUrl: candidate.url,
      sourceType: "product_page",
    };
  }

  throw new Error("Could not extract a usable image from this URL. Please provide another product/image URL.");
}

function normalizePublicUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("URL is required");
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("Invalid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Only http/https URLs are supported");
  }
  if (!isPublicHostname(url.hostname)) {
    throw new Error("Private/local URLs are not allowed");
  }
  return url.toString();
}

function isPublicHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
    return false;
  }
  const ipVersion = isIP(host);
  if (ipVersion === 4) {
    const octets = host.split(".").map((part) => Number(part));
    if (octets.length !== 4 || octets.some((part) => Number.isNaN(part))) {
      return false;
    }
    if (octets[0] === 10 || octets[0] === 127 || octets[0] === 0) return false;
    if (octets[0] === 169 && octets[1] === 254) return false;
    if (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) return false;
    if (octets[0] === 192 && octets[1] === 168) return false;
    return true;
  }
  if (ipVersion === 6) {
    if (host === "::1" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd")) {
      return false;
    }
  }
  return true;
}

async function tryFetchAsImage(url: string, maxBytes: number): Promise<{ buffer: Buffer; mimeType: string } | null> {
  const response = await axios.get<ArrayBuffer>(url, {
    responseType: "arraybuffer",
    timeout: 25000,
    maxRedirects: 5,
    maxContentLength: maxBytes + 1024,
    maxBodyLength: maxBytes + 1024,
    headers: {
      "User-Agent": "ModernFashionTryOnImporter/1.0",
      Accept: "image/webp,image/jpeg,image/png,image/*;q=0.8,*/*;q=0.5",
    },
    validateStatus: (status) => status >= 200 && status < 400,
  });

  const contentType = String(response.headers["content-type"] || "")
    .split(";")[0]
    .trim()
    .toLowerCase();

  if (!isAllowedTryOnMimeType(contentType)) {
    return null;
  }

  const buffer = Buffer.from(response.data);
  if (buffer.byteLength === 0 || buffer.byteLength > maxBytes) {
    throw new Error(`Image is empty or too large (max ${(maxBytes / (1024 * 1024)).toFixed(0)} MB).`);
  }

  return { buffer, mimeType: contentType };
}

async function fetchHtml(url: string): Promise<string> {
  const response = await axios.get<string>(url, {
    responseType: "text",
    timeout: 20000,
    maxRedirects: 5,
    maxContentLength: MAX_HTML_BYTES,
    maxBodyLength: MAX_HTML_BYTES,
    headers: {
      "User-Agent": "ModernFashionTryOnImporter/1.0",
      Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
    },
    validateStatus: (status) => status >= 200 && status < 400,
  });

  const contentType = String(response.headers["content-type"] || "")
    .split(";")[0]
    .trim()
    .toLowerCase();

  if (contentType && !contentType.includes("html") && !contentType.includes("xml") && !contentType.includes("text/plain")) {
    throw new Error("URL is not an image and not an HTML product page.");
  }

  return typeof response.data === "string" ? response.data : "";
}

function collectImageCandidates(html: string, baseUrl: string): Candidate[] {
  const candidates: Candidate[] = [];
  const add = (rawValue: string, score: number) => {
    const cleaned = decodeHtmlEntities(rawValue).trim();
    if (!cleaned || cleaned.startsWith("data:")) {
      return;
    }
    let url: URL;
    try {
      url = new URL(cleaned, baseUrl);
    } catch {
      return;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return;
    }
    if (!isPublicHostname(url.hostname)) {
      return;
    }
    candidates.push({ url: url.toString(), score });
  };

  const metaRegex = /<meta\b[^>]*>/gi;
  for (const tag of html.match(metaRegex) || []) {
    const property = readAttr(tag, "property") || readAttr(tag, "name");
    const content = readAttr(tag, "content");
    if (!property || !content) {
      continue;
    }
    const p = property.toLowerCase();
    if (p === "og:image" || p === "og:image:secure_url") {
      add(content, 1000);
      continue;
    }
    if (p === "twitter:image" || p === "twitter:image:src") {
      add(content, 900);
    }
  }

  const linkRegex = /<link\b[^>]*>/gi;
  for (const tag of html.match(linkRegex) || []) {
    const rel = (readAttr(tag, "rel") || "").toLowerCase();
    const href = readAttr(tag, "href");
    if (!href) continue;
    if (rel.includes("image_src") || rel.includes("preload")) {
      add(href, rel.includes("image_src") ? 850 : 400);
    }
  }

  const imgRegex = /<img\b[^>]*>/gi;
  for (const tag of html.match(imgRegex) || []) {
    const src = readAttr(tag, "src") || readAttr(tag, "data-src") || readAttr(tag, "data-original");
    if (!src) continue;
    const alt = (readAttr(tag, "alt") || "").toLowerCase();
    let score = 250;
    if (alt.includes("product") || alt.includes("sản phẩm")) score += 120;
    if (alt.includes("zoom") || alt.includes("detail")) score += 80;
    if (src.includes("/products/") || src.includes("product")) score += 100;
    if (src.includes("thumb")) score -= 60;
    if (src.includes("avatar") || src.includes("logo") || src.includes("icon") || src.includes("sprite")) score -= 300;
    add(src, score);
  }

  const unique = new Map<string, Candidate>();
  for (const item of candidates) {
    const existing = unique.get(item.url);
    if (!existing || item.score > existing.score) {
      unique.set(item.url, item);
    }
  }

  return [...unique.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_CANDIDATES);
}

function readAttr(tag: string, attrName: string): string | null {
  const regex = new RegExp(`${attrName}\\s*=\\s*([\"'])(.*?)\\1`, "i");
  const match = tag.match(regex);
  if (match && match[2]) return match[2];
  const rawRegex = new RegExp(`${attrName}\\s*=\\s*([^\\s>]+)`, "i");
  const raw = tag.match(rawRegex);
  return raw?.[1] || null;
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}

function filenameFromUrl(urlString: string, mimeType: string): string {
  const ext = mimeType === "image/png" ? ".png" : mimeType === "image/webp" ? ".webp" : ".jpg";
  try {
    const parsed = new URL(urlString);
    const base = path.basename(parsed.pathname || "");
    if (base && base.includes(".")) {
      return base;
    }
  } catch {
    // ignore
  }
  return `imported${ext}`;
}
