import { Link } from "react-router-dom";
import { formatVnd } from "../lib/format";

type ProductCardProps = {
  product: {
    id: string;
    slug: string;
    name: string;
    priceVnd: number;
    compareAtVnd?: number | null;
    imageUrl?: string | null;
    category?: { name: string };
  };
};

export function ProductCard({ product }: ProductCardProps) {
  return (
    <article className="mf-product-card">
      <Link to={`/product/${product.slug}`} className="mf-product-image-wrap">
        <img
          src={product.imageUrl || "https://picsum.photos/seed/fashion/700/900"}
          alt={product.name}
          className="mf-product-image"
          loading="lazy"
          decoding="async"
        />
      </Link>
      <div className="mf-product-body">
        <p className="mf-kicker">{product.category?.name || "Fashion"}</p>
        <h3>
          <Link to={`/product/${product.slug}`}>{product.name}</Link>
        </h3>
        <div className="mf-price">
          <strong>{formatVnd(product.priceVnd)}</strong>
          {product.compareAtVnd ? <span>{formatVnd(product.compareAtVnd)}</span> : null}
        </div>
      </div>
    </article>
  );
}
