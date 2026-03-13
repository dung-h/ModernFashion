import type { ThemeDefinition } from "../types";

export const minimalSandTheme: ThemeDefinition = {
  key: "minimal_sand",
  label: "Minimal Sand",
  description: "Warm neutral tones, calm spacing, and clean typography rhythm.",
  vars: {
    "--mf-font-display": "'Cormorant Garamond', Georgia, serif",
    "--mf-font-body": "'Work Sans', 'Segoe UI', sans-serif",
    "--mf-bg": "#f2ece1",
    "--mf-surface": "rgba(255,255,255,0.8)",
    "--mf-surface-strong": "rgba(255,255,255,0.94)",
    "--mf-text": "#27231b",
    "--mf-muted": "#6f675c",
    "--mf-primary": "#70533a",
    "--mf-accent": "#ad7b4d",
    "--mf-border": "rgba(112,83,58,0.2)",
    "--mf-shadow": "0 20px 56px rgba(100,79,55,0.16)",
    "--mf-radius": "20px",
    "--mf-bg-layer": "radial-gradient(circle at 85% 5%, rgba(173,123,77,0.18), transparent 45%), radial-gradient(circle at 12% 20%, rgba(112,83,58,0.12), transparent 40%), linear-gradient(180deg, #f2ece1 0%, #eae2d4 100%)",
  },
};
