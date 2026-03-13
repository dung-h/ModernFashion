export type ThemeKey = "luxury_editorial" | "street_neon" | "minimal_sand";

export type ThemeDefinition = {
  key: ThemeKey;
  label: string;
  description: string;
  vars: Record<string, string>;
};
