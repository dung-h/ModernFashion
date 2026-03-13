export type ThemeKey = "luxury_editorial" | "street_neon" | "minimal_sand";

export type UserRole = "customer" | "admin";

export type ProductSummary = {
  id: string;
  slug: string;
  name: string;
  priceVnd: number;
  compareAtVnd?: number | null;
  categorySlug: string;
  imageUrl?: string | null;
};

export type BotSuggestion = {
  label: string;
  payload: string;
};

export type TryOnJobStatus = "queued" | "processing" | "done" | "failed";
