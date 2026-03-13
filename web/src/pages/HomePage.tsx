import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../lib/api";
import { ProductCard } from "../components/ProductCard";
import { usePageMeta } from "../lib/usePageMeta";

type Product = {
  id: string;
  slug: string;
  name: string;
  priceVnd: number;
  compareAtVnd?: number | null;
  imageUrl?: string | null;
  category?: { name: string };
};

type Lookbook = {
  id: string;
  slug: string;
  title: string;
  description?: string | null;
  coverImage?: string | null;
  itemCount: number;
  items: Product[];
};

export function HomePage() {
  usePageMeta({
    title: "Luxury Editorial Fashion",
    description:
      "Explore ModernFashion lookbooks, featured collections, and premium ready-to-wear pieces curated for city movement.",
  });

  const [items, setItems] = useState<Product[]>([]);
  const [lookbooks, setLookbooks] = useState<Lookbook[]>([]);

  useEffect(() => {
    void Promise.all([api.get("/products", { params: { sort: "featured", limit: 10 } }), api.get("/lookbooks")])
      .then(([productsRes, lookbooksRes]) => {
        setItems(productsRes.data?.data?.items || []);
        setLookbooks(lookbooksRes.data?.data || []);
      })
      .catch(() => {
        setItems([]);
        setLookbooks([]);
      });
  }, []);

  const heroPrimary = lookbooks[0]?.coverImage || "https://picsum.photos/seed/fashion-hero-1/900/1200";
  const heroSecondary = lookbooks[1]?.coverImage || "https://picsum.photos/seed/fashion-hero-2/700/900";

  return (
    <div className="mf-page">
      <section className="mf-hero">
        <div>
          <p className="mf-kicker">Spring / Summer 2026</p>
          <h1>Editorial silhouettes for everyday city movement.</h1>
          <p>
            ModernFashion combines elevated cuts, premium fabrics, and practical fits. Explore new drops and let the
            stylist bot guide you to your best match.
          </p>
          <div className="mf-hero-actions">
            <Link className="mf-btn" to="/collection">
              Explore collection
            </Link>
            <Link className="mf-btn mf-btn-ghost" to="/try-on">
              Virtual try-on (beta)
            </Link>
          </div>
        </div>
        <div className="mf-hero-grid">
          <img src={heroPrimary} alt="Featured collection" loading="eager" fetchPriority="high" />
          <img src={heroSecondary} alt="Lookbook preview" loading="lazy" decoding="async" />
        </div>
      </section>

      <section>
        <div className="mf-section-head">
          <h2>Curated Collections</h2>
          <Link to="/collection">Browse catalog</Link>
        </div>

        <div className="mf-grid-collections">
          {lookbooks.map((lookbook) => (
            <article key={lookbook.id} className="mf-collection-card">
              <Link to={`/collection?lookbook=${lookbook.slug}`}>
                <img
                  src={lookbook.coverImage || "https://picsum.photos/seed/lookbook/900/1200"}
                  alt={lookbook.title}
                  loading="lazy"
                  decoding="async"
                />
              </Link>
              <div className="mf-collection-body">
                <p className="mf-kicker">Collection</p>
                <h3>
                  <Link to={`/collection?lookbook=${lookbook.slug}`}>{lookbook.title}</Link>
                </h3>
                <p>{lookbook.description || "Curated editorial looks by ModernFashion stylists."}</p>
                <p className="mf-collection-meta">{lookbook.itemCount} featured items</p>
                <div className="mf-collection-tags">
                  {lookbook.items.slice(0, 3).map((item) => (
                    <Link key={item.id} to={`/product/${item.slug}`}>
                      {item.name}
                    </Link>
                  ))}
                </div>
              </div>
            </article>
          ))}
        </div>
      </section>

      <section>
        <div className="mf-section-head">
          <h2>Featured Picks</h2>
          <Link to="/collection">View all</Link>
        </div>

        <div className="mf-grid-products">
          {items.map((item) => (
            <ProductCard key={item.id} product={item} />
          ))}
        </div>
      </section>
    </div>
  );
}
