import { useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { api, getErrorMessage } from "../lib/api";
import { formatVnd } from "../lib/format";
import { usePageMeta } from "../lib/usePageMeta";

type ProductDetail = {
  id: string;
  name: string;
  slug: string;
  description: string;
  priceVnd: number;
  compareAtVnd?: number | null;
  media: Array<{ id: string; url: string; altText?: string | null }>;
  variants: Array<{ id: string; sku: string; size?: string | null; color?: string | null; inventory?: { stockQty: number } | null }>;
};

export function ProductPage() {
  const { slug } = useParams();
  const [product, setProduct] = useState<ProductDetail | null>(null);
  const [variantId, setVariantId] = useState<string>("");
  const [qty, setQty] = useState(1);
  const [status, setStatus] = useState("");

  usePageMeta({
    title: product ? product.name : "Product detail",
    description: product?.description || "Explore product details, variants, and live stock information.",
  });

  useEffect(() => {
    if (!slug) return;
    void api
      .get(`/products/${slug}`)
      .then((res) => {
        const data = res.data?.data as ProductDetail;
        setProduct(data);
        if (data?.variants?.[0]) {
          setVariantId(data.variants[0].id);
        }
      })
      .catch(() => setProduct(null));
  }, [slug]);

  const selectedVariant = useMemo(
    () => product?.variants.find((v) => v.id === variantId) || null,
    [product, variantId],
  );

  async function addToCart() {
    if (!product) return;
    try {
      await api.post("/cart/items", {
        productId: product.id,
        variantId: variantId || undefined,
        quantity: qty,
      });
      setStatus("Added to cart");
    } catch (error) {
      setStatus(getErrorMessage(error));
    }
  }

  if (!product) {
    return <div className="mf-page">Product not found.</div>;
  }

  return (
    <div className="mf-page mf-product-detail">
      <div className="mf-product-gallery">
        <img
          src={product.media[0]?.url || "https://picsum.photos/seed/pdp/900/1200"}
          alt={product.name}
          loading="eager"
          fetchPriority="high"
        />
      </div>

      <div className="mf-product-info">
        <p className="mf-kicker">Ready to wear</p>
        <h1>{product.name}</h1>
        <div className="mf-price">
          <strong>{formatVnd(product.priceVnd)}</strong>
          {product.compareAtVnd ? <span>{formatVnd(product.compareAtVnd)}</span> : null}
        </div>
        <p>{product.description}</p>

        {product.variants.length ? (
          <label>
            Variant
            <select value={variantId} onChange={(e) => setVariantId(e.target.value)}>
              {product.variants.map((variant) => (
                <option key={variant.id} value={variant.id}>
                  {variant.sku} {variant.size ? `• ${variant.size}` : ""} {variant.color ? `• ${variant.color}` : ""}
                </option>
              ))}
            </select>
          </label>
        ) : null}

        {selectedVariant?.inventory ? <p>Stock: {selectedVariant.inventory.stockQty}</p> : null}

        <label>
          Quantity
          <input type="number" min={1} max={10} value={qty} onChange={(e) => setQty(Math.max(1, Number(e.target.value || 1)))} />
        </label>

        <button className="mf-btn" onClick={() => void addToCart()}>
          Add to cart
        </button>

        {status ? <p>{status}</p> : null}
      </div>
    </div>
  );
}
