import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { appConfig } from "../config";

const MIME_EXTENSION: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};

export function isAllowedTryOnMimeType(mimeType: string): boolean {
  return Object.hasOwn(MIME_EXTENSION, mimeType.trim().toLowerCase());
}

export function getTryOnStorageRoot(): string {
  return path.resolve(process.cwd(), appConfig.tryOnStorageDir);
}

export async function ensureTryOnStorageRoot(): Promise<string> {
  const root = getTryOnStorageRoot();
  await mkdir(root, { recursive: true });
  return root;
}

export async function persistTryOnUpload(input: {
  userId: string;
  mimeType: string;
  originalName?: string;
  buffer: Buffer;
}): Promise<{
  storageKey: string;
  absolutePath: string;
  originalName?: string;
  mimeType: string;
  sizeBytes: number;
}> {
  const mimeType = input.mimeType.trim().toLowerCase();
  const ext = MIME_EXTENSION[mimeType];
  if (!ext) {
    throw new Error("Unsupported file type");
  }

  const root = await ensureTryOnStorageRoot();
  const storageKey = `${input.userId}_${Date.now()}_${randomUUID().replace(/-/g, "")}${ext}`;
  const absolutePath = path.join(root, storageKey);
  await writeFile(absolutePath, input.buffer);

  return {
    storageKey,
    absolutePath,
    originalName: input.originalName,
    mimeType,
    sizeBytes: input.buffer.byteLength,
  };
}

export function resolveTryOnAssetPath(storageKey: string): string {
  return path.join(getTryOnStorageRoot(), storageKey);
}

export async function deleteTryOnAssetByStorageKey(storageKey: string): Promise<void> {
  const absolutePath = resolveTryOnAssetPath(storageKey);
  await rm(absolutePath, { force: true });
}

type TryOnImageMetadata = {
  width: number;
  height: number;
  mimeType: string;
};

function parsePngSize(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.byteLength < 24) return null;
  const signature = buffer.subarray(0, 8).toString("hex");
  if (signature !== "89504e470d0a1a0a") return null;
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (width <= 0 || height <= 0) return null;
  return { width, height };
}

function parseJpegSize(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.byteLength < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) {
    return null;
  }
  let offset = 2;
  while (offset + 9 < buffer.byteLength) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buffer[offset + 1];
    offset += 2;
    if (marker === 0xd8 || marker === 0xd9) {
      continue;
    }
    if (offset + 2 > buffer.byteLength) {
      break;
    }
    const segmentLength = buffer.readUInt16BE(offset);
    if (segmentLength < 2 || offset + segmentLength > buffer.byteLength) {
      break;
    }
    const isSofMarker =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSofMarker && segmentLength >= 7) {
      const height = buffer.readUInt16BE(offset + 3);
      const width = buffer.readUInt16BE(offset + 5);
      if (width > 0 && height > 0) {
        return { width, height };
      }
    }
    offset += segmentLength;
  }
  return null;
}

function parseWebpSize(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.byteLength < 30) return null;
  if (buffer.toString("ascii", 0, 4) !== "RIFF" || buffer.toString("ascii", 8, 12) !== "WEBP") {
    return null;
  }
  const chunkType = buffer.toString("ascii", 12, 16);
  if (chunkType === "VP8X" && buffer.byteLength >= 30) {
    const widthMinus1 = buffer.readUIntLE(24, 3);
    const heightMinus1 = buffer.readUIntLE(27, 3);
    return { width: widthMinus1 + 1, height: heightMinus1 + 1 };
  }
  if (chunkType === "VP8 " && buffer.byteLength >= 30) {
    if (buffer[23] === 0x9d && buffer[24] === 0x01 && buffer[25] === 0x2a) {
      const width = buffer.readUInt16LE(26) & 0x3fff;
      const height = buffer.readUInt16LE(28) & 0x3fff;
      if (width > 0 && height > 0) {
        return { width, height };
      }
    }
  }
  if (chunkType === "VP8L" && buffer.byteLength >= 25) {
    const b0 = buffer[21];
    const b1 = buffer[22];
    const b2 = buffer[23];
    const b3 = buffer[24];
    const width = 1 + (b0 | ((b1 & 0x3f) << 8));
    const height = 1 + (((b1 >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10)) & 0x3fff);
    if (width > 0 && height > 0) {
      return { width, height };
    }
  }
  return null;
}

export async function readTryOnImageMetadataFromPath(input: {
  absolutePath: string;
  mimeType: string;
}): Promise<TryOnImageMetadata | null> {
  const mimeType = input.mimeType.trim().toLowerCase();
  const buffer = await readFile(input.absolutePath);
  let size: { width: number; height: number } | null = null;
  if (mimeType === "image/png") {
    size = parsePngSize(buffer);
  } else if (mimeType === "image/jpeg") {
    size = parseJpegSize(buffer);
  } else if (mimeType === "image/webp") {
    size = parseWebpSize(buffer);
  }
  if (!size) {
    return null;
  }
  return {
    width: size.width,
    height: size.height,
    mimeType,
  };
}
