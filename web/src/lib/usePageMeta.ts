import { useEffect } from "react";

const DEFAULT_TITLE = "ModernFashion - Luxury Editorial Clothing";
const DEFAULT_DESCRIPTION =
  "ModernFashion brings editorial-inspired clothing, curated lookbooks, and AI-assisted styling for modern wardrobes.";

function upsertMeta(name: string, content: string, attr: "name" | "property" = "name") {
  let meta = document.querySelector(`meta[${attr}="${name}"]`) as HTMLMetaElement | null;
  if (!meta) {
    meta = document.createElement("meta");
    meta.setAttribute(attr, name);
    document.head.appendChild(meta);
  }
  meta.setAttribute("content", content);
}

export function usePageMeta(options: { title?: string; description?: string; noIndex?: boolean }) {
  useEffect(() => {
    const title = options.title ? `${options.title} | ModernFashion` : DEFAULT_TITLE;
    const description = options.description || DEFAULT_DESCRIPTION;
    document.title = title;

    upsertMeta("description", description);
    upsertMeta("og:title", title, "property");
    upsertMeta("og:description", description, "property");
    upsertMeta("twitter:title", title);
    upsertMeta("twitter:description", description);
    upsertMeta("robots", options.noIndex ? "noindex,nofollow" : "index,follow");
  }, [options.description, options.noIndex, options.title]);
}
