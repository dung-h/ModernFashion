import { FormEvent, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, getErrorMessage } from "../lib/api";
import { setSession } from "../lib/session";
import { usePageMeta } from "../lib/usePageMeta";

export function AuthPage() {
  usePageMeta({
    title: "Sign in",
    description: "Sign in or register to manage orders and checkout faster.",
    noIndex: true,
  });

  const navigate = useNavigate();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [form, setForm] = useState({ email: "", password: "", fullName: "", phone: "" });
  const [message, setMessage] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    setMessage("");
    try {
      const endpoint = mode === "login" ? "/auth/login" : "/auth/register";
      const payload =
        mode === "login"
          ? { email: form.email, password: form.password }
          : { email: form.email, password: form.password, fullName: form.fullName, phone: form.phone };

      const res = await api.post(endpoint, payload);
      const data = res.data?.data;
      setSession(data);
      navigate("/");
      window.location.reload();
    } catch (error) {
      setMessage(getErrorMessage(error));
    }
  }

  return (
    <div className="mf-page mf-auth-page">
      <h1>{mode === "login" ? "Sign in" : "Create account"}</h1>
      <form className="mf-form" onSubmit={submit}>
        {mode === "register" ? (
          <label>
            Full name
            <input value={form.fullName} onChange={(e) => setForm((s) => ({ ...s, fullName: e.target.value }))} required />
          </label>
        ) : null}

        <label>
          Email
          <input type="email" value={form.email} onChange={(e) => setForm((s) => ({ ...s, email: e.target.value }))} required />
        </label>

        {mode === "register" ? (
          <label>
            Phone
            <input value={form.phone} onChange={(e) => setForm((s) => ({ ...s, phone: e.target.value }))} required />
          </label>
        ) : null}

        <label>
          Password
          <input type="password" value={form.password} onChange={(e) => setForm((s) => ({ ...s, password: e.target.value }))} required />
        </label>

        <button className="mf-btn" type="submit">
          {mode === "login" ? "Sign in" : "Register"}
        </button>
      </form>

      <button className="mf-btn mf-btn-ghost" onClick={() => setMode(mode === "login" ? "register" : "login")}>
        {mode === "login" ? "Need an account? Register" : "Already have account? Sign in"}
      </button>

      {message ? <p>{message}</p> : null}
    </div>
  );
}
