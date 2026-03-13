import { FormEvent, useMemo, useRef, useState } from "react";
import { api, getErrorMessage } from "../lib/api";
import { usePageMeta } from "../lib/usePageMeta";

export function CheckoutPage() {
  usePageMeta({
    title: "Checkout",
    description: "Complete shipping details and confirm payment method for your order.",
    noIndex: true,
  });

  const [form, setForm] = useState({
    customerName: "",
    customerPhone: "",
    customerAddress: "",
    note: "",
    paymentMethod: "cod",
  });
  const [message, setMessage] = useState("");
  const [paymentUrl, setPaymentUrl] = useState<string>("");
  const [submitting, setSubmitting] = useState(false);
  const lastPayloadKeyRef = useRef<string | null>(null);
  const idempotencyKeyRef = useRef<string | null>(null);

  const normalizedPayload = useMemo(
    () => ({
      customerName: form.customerName.trim(),
      customerPhone: form.customerPhone.trim(),
      customerAddress: form.customerAddress.trim(),
      note: form.note.trim(),
      paymentMethod: form.paymentMethod,
    }),
    [form],
  );

  function makePayloadKey() {
    return JSON.stringify(normalizedPayload);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;

    setMessage("");
    setPaymentUrl("");
    setSubmitting(true);

    const payloadKey = makePayloadKey();
    if (!idempotencyKeyRef.current || lastPayloadKeyRef.current !== payloadKey) {
      idempotencyKeyRef.current = `checkout-${crypto.randomUUID()}`;
      lastPayloadKeyRef.current = payloadKey;
    }

    try {
      const res = await api.post("/checkout", normalizedPayload, {
        headers: {
          "x-idempotency-key": idempotencyKeyRef.current,
        },
      });

      const replayed = Boolean(res.data?.meta?.replayed);
      const orderCode = res.data?.data?.orderCode;
      setMessage(
        replayed
          ? `Order replayed safely: ${orderCode}`
          : `Order created: ${orderCode}`,
      );

      if (orderCode && normalizedPayload.paymentMethod !== "cod") {
        try {
          const paymentRes = await api.post("/payments/create", { orderCode });
          const url = paymentRes.data?.data?.checkoutUrl || "";
          if (url) {
            setPaymentUrl(url);
            setMessage((prev) => `${prev}. Continue to payment to complete the order.`);
          }
        } catch (paymentError) {
          setMessage((prev) => `${prev}. ${getErrorMessage(paymentError)}`);
        }
      }

      setForm({ customerName: "", customerPhone: "", customerAddress: "", note: "", paymentMethod: "cod" });
      idempotencyKeyRef.current = null;
      lastPayloadKeyRef.current = null;
    } catch (error) {
      setMessage(getErrorMessage(error));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mf-page">
      <h1>Checkout</h1>
      <form className="mf-form" onSubmit={submit}>
        <label>
          Receiver name
          <input value={form.customerName} onChange={(e) => setForm((s) => ({ ...s, customerName: e.target.value }))} required />
        </label>
        <label>
          Phone
          <input value={form.customerPhone} onChange={(e) => setForm((s) => ({ ...s, customerPhone: e.target.value }))} required />
        </label>
        <label>
          Address
          <textarea value={form.customerAddress} onChange={(e) => setForm((s) => ({ ...s, customerAddress: e.target.value }))} required />
        </label>
        <label>
          Note
          <textarea value={form.note} onChange={(e) => setForm((s) => ({ ...s, note: e.target.value }))} />
        </label>
        <label>
          Payment method
          <select
            value={form.paymentMethod}
            onChange={(e) => setForm((s) => ({ ...s, paymentMethod: e.target.value }))}
          >
            <option value="cod">Cash on delivery</option>
            <option value="bank_transfer">Bank transfer</option>
            <option value="mock_gateway">Online payment (mock gateway)</option>
          </select>
        </label>
        <button className="mf-btn" type="submit" disabled={submitting}>
          {submitting ? "Processing..." : "Confirm checkout"}
        </button>
      </form>

      {message ? <p>{message}</p> : null}
      {paymentUrl ? (
        <p>
          <a href={paymentUrl} target="_blank" rel="noreferrer">
            Open payment page
          </a>
        </p>
      ) : null}
    </div>
  );
}
