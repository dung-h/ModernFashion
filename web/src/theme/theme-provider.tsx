import { createContext, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import type { ThemeDefinition, ThemeKey } from "./types";
import { luxuryEditorialTheme } from "./presets/luxuryEditorial";
import { streetNeonTheme } from "./presets/streetNeon";
import { minimalSandTheme } from "./presets/minimalSand";

const THEMES: Record<ThemeKey, ThemeDefinition> = {
  luxury_editorial: luxuryEditorialTheme,
  street_neon: streetNeonTheme,
  minimal_sand: minimalSandTheme,
};

type ThemeContextValue = {
  theme: ThemeDefinition;
  themeKey: ThemeKey;
  setThemeKey: (next: ThemeKey) => void;
  allThemes: ThemeDefinition[];
};

const ThemeContext = createContext<ThemeContextValue | null>(null);

function applyTheme(theme: ThemeDefinition) {
  const root = document.documentElement;
  for (const [key, value] of Object.entries(theme.vars)) {
    root.style.setProperty(key, value);
  }
  document.body.dataset.theme = theme.key;
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [themeKey, setThemeKey] = useState<ThemeKey>(() => {
    const saved = localStorage.getItem("mf_theme_key");
    if (saved && saved in THEMES) {
      return saved as ThemeKey;
    }
    return "luxury_editorial";
  });

  useEffect(() => {
    const theme = THEMES[themeKey];
    applyTheme(theme);
    localStorage.setItem("mf_theme_key", themeKey);
  }, [themeKey]);

  const value = useMemo<ThemeContextValue>(() => {
    return {
      theme: THEMES[themeKey],
      themeKey,
      setThemeKey,
      allThemes: Object.values(THEMES),
    };
  }, [themeKey]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error("useTheme must be used inside ThemeProvider");
  }
  return ctx;
}
