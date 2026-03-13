import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ProductCard } from "../components/ProductCard";
import { api } from "../lib/api";
import { usePageMeta } from "../lib/usePageMeta";

type Product = {
  id: string;
  slug: string;
  name: string;
  priceVnd: number;
  compareAtVnd?: number | null;
  imageUrl?: string | null;
  category?: { slug?: string; name: string };
};

type Category = { id: string; slug: string; name: string };

type LookbookSummary = {
  id: string;
  slug: string;
  title: string;
  description?: string | null;
  coverImage?: string | null;
  itemCount: number;
};

type LookbookDetail = {
  id: string;
  slug: string;
  title: string;
  description?: string | null;
  coverImage?: string | null;
  items: Product[];
};

function sortProducts(input: Product[], sort: string): Product[] {
  const next = [...input];
  if (sort === "price_asc") {
    next.sort((a, b) => a.priceVnd - b.priceVnd);
    return next;
  }
  if (sort === "price_desc") {
    next.sort((a, b) => b.priceVnd - a.priceVnd);
    return next;
  }
  if (sort === "featured") {
    return next;
  }
  return next;
}

export function CollectionPage() {
  usePageMeta({
    title: "Collection",
    description: "Browse all ModernFashion collections, categories, and curated lookbook drops.",
  });

  const [searchParams, setSearchParams] = useSearchParams();
  const [items, setItems] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [lookbooks, setLookbooks] = useState<LookbookSummary[]>([]);
  const [activeLookbook, setActiveLookbook] = useState<LookbookDetail | null>(null);
  const [loading, setLoading] = useState(false);

  const query = useMemo(
    () => ({
      q: searchParams.get("q") || "",
      category: searchParams.get("category") || "",
      sort: searchParams.get("sort") || "newest",
      lookbook: searchParams.get("lookbook") || "",
    }),
    [searchParams],
  );

  useEffect(() => {
    void Promise.all([api.get("/categories"), api.get("/lookbooks")])
      .then(([categoryRes, lookbookRes]) => {
        setCategories(categoryRes.data?.data || []);
        setLookbooks(lookbookRes.data?.data || []);
      })
      .catch(() => {
        setCategories([]);
        setLookbooks([]);
      });
  }, []);

  useEffect(() => {
    setLoading(true);

    if (query.lookbook) {
      void api
        .get(`/lookbooks/${query.lookbook}`)
        .then((res) => {
          const lookbook = (res.data?.data || null) as LookbookDetail | null;
          if (!lookbook) {
            setItems([]);
            setActiveLookbook(null);
            return;
          }

          let scoped = [...lookbook.items];
          if (query.q.trim()) {
            const needle = query.q.trim().toLowerCase();
            scoped = scoped.filter(
              (item) => item.name.toLowerCase().includes(needle) || item.category?.name?.toLowerCase().includes(needle),
            );
          }
          if (query.category) {
            scoped = scoped.filter((item) => item.category?.slug === query.category);
          }

          setItems(sortProducts(scoped, query.sort));
          setActiveLookbook(lookbook);
        })
        .catch(() => {
          setItems([]);
          setActiveLookbook(null);
        })
        .finally(() => setLoading(false));
      return;
    }

    void api
      .get("/products", { params: { q: query.q, category: query.category, sort: query.sort, limit: 24 } })
      .then((res) => {
        setItems(res.data?.data?.items || []);
        setActiveLookbook(null);
      })
      .catch(() => {
        setItems([]);
        setActiveLookbook(null);
      })
      .finally(() => setLoading(false));
  }, [query.q, query.category, query.sort, query.lookbook]);

  return (
    <div className="mf-page">
      <section className="mf-filter-row">
        <input
          value={query.q}
          placeholder="Search product"
          onChange={(e) => {
            const next = new URLSearchParams(searchParams);
            if (e.target.value) {
              next.set("q", e.target.value);
            } else {
              next.delete("q");
            }
            setSearchParams(next);
          }}
        />

        <select
          value={query.lookbook}
          onChange={(e) => {
            const next = new URLSearchParams(searchParams);
            if (e.target.value) {
              next.set("lookbook", e.target.value);
            } else {
              next.delete("lookbook");
            }
            setSearchParams(next);
          }}
        >
          <option value="">All collections</option>
          {lookbooks.map((lookbook) => (
            <option key={lookbook.id} value={lookbook.slug}>
              {lookbook.title}
            </option>
          ))}
        </select>

        <select
          value={query.category}
          onChange={(e) => {
            const next = new URLSearchParams(searchParams);
            if (e.target.value) next.set("category", e.target.value);
            else next.delete("category");
            setSearchParams(next);
          }}
        >
          <option value="">All categories</option>
          {categories.map((c) => (
            <option key={c.id} value={c.slug}>
              {c.name}
            </option>
          ))}
        </select>

        <select
          value={query.sort}
          onChange={(e) => {
            const next = new URLSearchParams(searchParams);
            next.set("sort", e.target.value);
            setSearchParams(next);
          }}
        >
          <option value="newest">Newest</option>
          <option value="featured">Featured</option>
          <option value="price_asc">Price low to high</option>
          <option value="price_desc">Price high to low</option>
        </select>
      </section>

      <section className="mf-chip-row">
        <button
          className={`mf-chip ${query.lookbook ? "" : "is-active"}`}
          onClick={() => {
            const next = new URLSearchParams(searchParams);
            next.delete("lookbook");
            setSearchParams(next);
          }}
        >
          All catalog
        </button>
        {lookbooks.map((lookbook) => (
          <button
            key={lookbook.id}
            className={`mf-chip ${query.lookbook === lookbook.slug ? "is-active" : ""}`}
            onClick={() => {
              const next = new URLSearchParams(searchParams);
              next.set("lookbook", lookbook.slug);
              setSearchParams(next);
            }}
          >
            {lookbook.title}
          </button>
        ))}
      </section>

      {activeLookbook ? (
        <section className="mf-collection-hero">
          <img
            src={activeLookbook.coverImage || "https://picsum.photos/seed/lookbook-hero/1200/700"}
            alt={activeLookbook.title}
            loading="lazy"
            decoding="async"
          />
          <div>
            <p className="mf-kicker">Lookbook</p>
            <h2>{activeLookbook.title}</h2>
            <p>{activeLookbook.description || "Curated selection from our stylist team."}</p>
          </div>
        </section>
      ) : null}

      {loading ? <p>Loading products...</p> : null}
      {!loading && items.length === 0 ? <p>No items found for this filter.</p> : null}

      <div className="mf-grid-products">
        {items.map((item) => (
          <ProductCard key={item.id} product={item} />
        ))}
      </div>
    </div>
  );
}
