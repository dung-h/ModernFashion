import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, getErrorMessage } from "../lib/api";
import { usePageMeta } from "../lib/usePageMeta";

export function MockPaymentPage() {
  usePageMeta({
    title: "Mock Payment",
    description: "Mock payment confirmation page for development and QA.",
    noIndex: true,
  });

  const [searchParams] = useSearchParams();
  const providerRef = useMemo(() => searchParams.get("providerRef") || "", [searchParams]);
  const [status, setStatus] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [orderCode, setOrderCode] = useState("");

  async function confirm(success: boolean) {
    if (!providerRef || submitting) return;
    setSubmitting(true);
    setStatus("");
    try {
      const res = await api.post("/payments/mock/confirm", {
        providerRef,
        success,
      });
      const reason = res.data?.data?.reason || (success ? "paid" : "failed");
      const code = res.data?.data?.orderCode || "";
      setOrderCode(code);
      setStatus(success ? `Payment marked as ${reason}` : `Payment marked as ${reason}`);
    } catch (error) {
      setStatus(getErrorMessage(error));
    } finally {
      setSubmitting(false);
    }
  }

  if (!providerRef) {
    return (
      <div className="mf-page">
        <h1>Mock Payment</h1>
        <p>Missing provider reference.</p>
        <Link className="mf-btn" to="/">
          Back home
        </Link>
      </div>
    );
  }

  return (
    <div className="mf-page">
      <h1>Mock Payment Gateway</h1>
      <p>Provider ref: {providerRef}</p>
      <p>This page simulates payment confirmation for testing/development.</p>
      <div className="mf-hero-actions">
        <button className="mf-btn" disabled={submitting} onClick={() => void confirm(true)}>
          Pay success
        </button>
        <button className="mf-btn mf-btn-ghost" disabled={submitting} onClick={() => void confirm(false)}>
          Pay fail
        </button>
      </div>
      {status ? <p>{status}</p> : null}
      {orderCode ? (
        <p>
          <Link to={`/track-order`}>Track order</Link> with code: <strong>{orderCode}</strong>
        </p>
      ) : null}
    </div>
  );
}
