import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { usePageMeta } from "../lib/usePageMeta";

export function FaqPage() {
  usePageMeta({
    title: "FAQ",
    description: "Find answers about shipping, returns, sizing, and payments at ModernFashion.",
  });

  const [items, setItems] = useState<any[]>([]);

  useEffect(() => {
    void api
      .get("/faqs")
      .then((res) => setItems(res.data?.data || []))
      .catch(() => setItems([]));
  }, []);

  return (
    <div className="mf-page">
      <h1>FAQ</h1>
      <div className="mf-accordion">
        {items.map((item) => (
          <details key={item.id}>
            <summary>{item.question}</summary>
            <p>{item.answer}</p>
          </details>
        ))}
      </div>
    </div>
  );
}
