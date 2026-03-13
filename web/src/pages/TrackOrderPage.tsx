import { FormEvent, useState } from "react";
import { api, getErrorMessage } from "../lib/api";
import { formatVnd } from "../lib/format";
import { usePageMeta } from "../lib/usePageMeta";

export function TrackOrderPage() {
  usePageMeta({
    title: "Track Order",
    description: "Track order status and payment state using order code and phone verification.",
    noIndex: true,
  });

  const [code, setCode] = useState("");
  const [phone, setPhone] = useState("");
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setResult(null);

    try {
      const res = await api.get(`/orders/${code}`, { params: { phone } });
      setResult(res.data?.data || null);
    } catch (err) {
      setError(getErrorMessage(err));
    }
  }

  return (
    <div className="mf-page">
      <h1>Track your order</h1>
      <form className="mf-form-inline" onSubmit={submit}>
        <input placeholder="Order code" value={code} onChange={(e) => setCode(e.target.value)} required />
        <input placeholder="Phone" value={phone} onChange={(e) => setPhone(e.target.value)} required />
        <button className="mf-btn" type="submit">
          Check
        </button>
      </form>

      {error ? <p>{error}</p> : null}

      {result ? (
        <section className="mf-panel">
          <h3>
            {result.orderCode} • {result.status}
          </h3>
          <p>
            {result.customerName} • {result.customerPhone}
          </p>
          <p>{result.customerAddress}</p>
          <p>Total: {formatVnd(result.totalVnd)}</p>
          <p>
            Payment: {result.paymentMethod} • {result.paymentStatus}
          </p>
        </section>
      ) : null}
    </div>
  );
}
