import type { ThemeDefinition } from "../types";

export const streetNeonTheme: ThemeDefinition = {
  key: "street_neon",
  label: "Street Neon",
  description: "Electric palette with hard contrast and high-energy cards.",
  vars: {
    "--mf-font-display": "'Bebas Neue', 'Arial Black', sans-serif",
    "--mf-font-body": "'Space Grotesk', 'Segoe UI', sans-serif",
    "--mf-bg": "#070910",
    "--mf-surface": "rgba(14,18,32,0.8)",
    "--mf-surface-strong": "rgba(23,28,50,0.95)",
    "--mf-text": "#e8f4ff",
    "--mf-muted": "#90a4be",
    "--mf-primary": "#2af5ff",
    "--mf-accent": "#ff2fc3",
    "--mf-border": "rgba(42,245,255,0.35)",
    "--mf-shadow": "0 24px 70px rgba(0,0,0,0.55)",
    "--mf-radius": "16px",
    "--mf-bg-layer": "radial-gradient(circle at 10% 0%, rgba(255,47,195,0.25), transparent 45%), radial-gradient(circle at 90% 25%, rgba(42,245,255,0.2), transparent 45%), linear-gradient(180deg, #090b14 0%, #04060c 100%)",
  },
};
