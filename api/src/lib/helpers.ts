import crypto from "node:crypto";

export function slugify(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

export function orderCode(prefix = "MF"): string {
  const t = Date.now().toString(36).toUpperCase();
  const r = crypto.randomBytes(3).toString("hex").toUpperCase();
  return `${prefix}-${t}-${r}`;
}

export function safeNumber(input: unknown, fallback = 0): number {
  const v = Number(input);
  return Number.isFinite(v) ? v : fallback;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function buildPlaceholderImage(seed: string, width = 1024, height = 1365): string {
  const normalized = encodeURIComponent(seed.trim().toLowerCase() || "fashion");
  return `https://picsum.photos/seed/${normalized}/${width}/${height}`;
}
