import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, getErrorMessage } from "../lib/api";
import { formatVnd } from "../lib/format";
import { usePageMeta } from "../lib/usePageMeta";

type CartLine = {
  id: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  product: {
    slug: string;
    name: string;
    imageUrl?: string | null;
  };
};

export function CartPage() {
  usePageMeta({
    title: "Cart",
    description: "Review your selected items and prepare checkout.",
  });

  const [items, setItems] = useState<CartLine[]>([]);
  const [subtotal, setSubtotal] = useState(0);
  const [message, setMessage] = useState("");

  async function reload() {
    try {
      const res = await api.get("/cart");
      setItems(res.data?.data?.items || []);
      setSubtotal(res.data?.data?.summary?.subtotalVnd || 0);
    } catch (error) {
      setMessage(getErrorMessage(error));
    }
  }

  useEffect(() => {
    void reload();
  }, []);

  async function changeQuantity(id: string, quantity: number) {
    try {
      await api.patch(`/cart/items/${id}`, { quantity });
      await reload();
    } catch (error) {
      setMessage(getErrorMessage(error));
    }
  }

  async function remove(id: string) {
    try {
      await api.delete(`/cart/items/${id}`);
      await reload();
    } catch (error) {
      setMessage(getErrorMessage(error));
    }
  }

  return (
    <div className="mf-page">
      <h1>Cart</h1>

      <div className="mf-list">
        {items.map((item) => (
          <article key={item.id} className="mf-list-item">
            <img
              src={item.product.imageUrl || "https://picsum.photos/seed/cart/300/400"}
              alt={item.product.name}
              loading="lazy"
              decoding="async"
            />
            <div>
              <h3>
                <Link to={`/product/${item.product.slug}`}>{item.product.name}</Link>
              </h3>
              <p>
                {formatVnd(item.unitPrice)} x {item.quantity} = {formatVnd(item.lineTotal)}
              </p>
              <div className="mf-inline-actions">
                <button onClick={() => void changeQuantity(item.id, Math.max(1, item.quantity - 1))}>-</button>
                <button onClick={() => void changeQuantity(item.id, item.quantity + 1)}>+</button>
                <button onClick={() => void remove(item.id)}>Remove</button>
              </div>
            </div>
          </article>
        ))}
      </div>

      <aside className="mf-summary-card">
        <p>Subtotal: {formatVnd(subtotal)}</p>
        <Link className="mf-btn" to="/checkout">
          Checkout
        </Link>
      </aside>

      {message ? <p>{message}</p> : null}
    </div>
  );
}
