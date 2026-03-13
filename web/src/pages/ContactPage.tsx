import { FormEvent, useState } from "react";
import { api, getErrorMessage } from "../lib/api";
import { usePageMeta } from "../lib/usePageMeta";

export function ContactPage() {
  usePageMeta({
    title: "Contact",
    description: "Contact ModernFashion support for order issues, stylist help, or collaboration.",
  });

  const [form, setForm] = useState({ name: "", email: "", message: "" });
  const [message, setMessage] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    setMessage("");

    try {
      await api.post("/contact", form);
      setMessage("Your message has been sent.");
      setForm({ name: "", email: "", message: "" });
    } catch (error) {
      setMessage(getErrorMessage(error));
    }
  }

  return (
    <div className="mf-page">
      <h1>Contact us</h1>
      <form className="mf-form" onSubmit={submit}>
        <label>
          Name
          <input value={form.name} onChange={(e) => setForm((s) => ({ ...s, name: e.target.value }))} required />
        </label>
        <label>
          Email
          <input type="email" value={form.email} onChange={(e) => setForm((s) => ({ ...s, email: e.target.value }))} required />
        </label>
        <label>
          Message
          <textarea value={form.message} onChange={(e) => setForm((s) => ({ ...s, message: e.target.value }))} required />
        </label>
        <button className="mf-btn" type="submit">
          Send
        </button>
      </form>
      {message ? <p>{message}</p> : null}
    </div>
  );
}
