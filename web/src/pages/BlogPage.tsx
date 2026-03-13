import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { usePageMeta } from "../lib/usePageMeta";

export function BlogPage() {
  usePageMeta({
    title: "Style Journal",
    description: "Read ModernFashion editorial stories, styling notes, and seasonal trend updates.",
  });

  const [items, setItems] = useState<any[]>([]);

  useEffect(() => {
    void api
      .get("/posts", { params: { limit: 20 } })
      .then((res) => setItems(res.data?.data?.items || []))
      .catch(() => setItems([]));
  }, []);

  return (
    <div className="mf-page">
      <h1>Style Journal</h1>
      <div className="mf-list">
        {items.map((post) => (
          <article key={post.id} className="mf-list-item">
            <img
              src={post.coverImage || "https://picsum.photos/seed/blog/600/400"}
              alt={post.title}
              loading="lazy"
              decoding="async"
            />
            <div>
              <p className="mf-kicker">{post.category?.name || "Editorial"}</p>
              <h3>{post.title}</h3>
              <p>{post.excerpt || post.content?.slice(0, 140)}</p>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}
