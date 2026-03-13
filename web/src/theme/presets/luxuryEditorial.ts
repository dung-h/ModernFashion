import type { ThemeDefinition } from "../types";

export const luxuryEditorialTheme: ThemeDefinition = {
  key: "luxury_editorial",
  label: "Luxury Editorial",
  description: "Soft gold accents, deep charcoal surfaces, and elevated editorial spacing.",
  vars: {
    "--mf-font-display": "'Playfair Display', 'Times New Roman', serif",
    "--mf-font-body": "'Plus Jakarta Sans', 'Segoe UI', sans-serif",
    "--mf-bg": "#0f0f12",
    "--mf-surface": "rgba(255,255,255,0.06)",
    "--mf-surface-strong": "rgba(255,255,255,0.1)",
    "--mf-text": "#f6f2ea",
    "--mf-muted": "#c7bea9",
    "--mf-primary": "#d6b47e",
    "--mf-accent": "#ffd5a2",
    "--mf-border": "rgba(214,180,126,0.28)",
    "--mf-shadow": "0 30px 80px rgba(0,0,0,0.45)",
    "--mf-radius": "22px",
    "--mf-bg-layer": "radial-gradient(circle at 20% 10%, rgba(214,180,126,0.22), transparent 40%), radial-gradient(circle at 80% 0%, rgba(255,213,162,0.15), transparent 38%), linear-gradient(180deg, #101014 0%, #0b0b0d 100%)",
  },
};
