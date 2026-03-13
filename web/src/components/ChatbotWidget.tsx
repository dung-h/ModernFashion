import { useMemo, useState } from "react";
import { api, getErrorMessage } from "../lib/api";

type BotMessage = {
  role: "user" | "bot";
  text: string;
  suggestions?: Array<{ label: string; payload: string }>;
};

function getOrCreateGuestId(): string {
  const key = "mf_guest_chat_id";
  const existing = localStorage.getItem(key);
  if (existing) return existing;
  const id = `mf-web-${Math.random().toString(36).slice(2, 10)}`;
  localStorage.setItem(key, id);
  return id;
}

function normalizeSuggestions(raw: unknown): Array<{ label: string; payload: string }> {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((entry) => {
      if (typeof entry === "string") {
        return { label: entry, payload: entry };
      }
      if (entry && typeof entry === "object") {
        const label = String((entry as any).label || "").trim();
        const payload = String((entry as any).payload || "").trim();
        if (label && payload) {
          return { label, payload };
        }
      }
      return null;
    })
    .filter(Boolean) as Array<{ label: string; payload: string }>;
}

export function ChatbotWidget() {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [input, setInput] = useState("");
  const [history, setHistory] = useState<BotMessage[]>([
    {
      role: "bot",
      text: "Xin chào, mình là stylist bot của ModernFashion. Bạn muốn xem đồ theo style nào hôm nay?",
      suggestions: [
        { label: "Outfit đi làm", payload: "gợi ý outfit đi làm" },
        { label: "Tư vấn size", payload: "tư vấn size giúp mình" },
        { label: "Xem bộ sưu tập", payload: "xem collection mới" },
      ],
    },
  ]);

  const canSend = useMemo(() => input.trim().length > 0 && !loading, [input, loading]);

  async function sendMessage(message: string, actionPayload?: string) {
    const text = message.trim();
    if (!text && !actionPayload) return;

    setLoading(true);
    if (text) {
      setHistory((prev) => [...prev, { role: "user", text }]);
    }

    try {
      const response = await api.post("/chatbot", {
        userId: getOrCreateGuestId(),
        message: text,
        actionPayload,
        clientContext: {
          locale: "vi-VN",
        },
      });

      const data = response.data?.data || response.data;
      const reply = String(data?.reply || "Mình chưa hiểu rõ, bạn nói theo cách khác giúp mình nhé.");
      const suggestions = normalizeSuggestions(data?.ui?.suggestions);

      setHistory((prev) => [...prev, { role: "bot", text: reply, suggestions }]);
    } catch (error) {
      setHistory((prev) => [...prev, { role: "bot", text: getErrorMessage(error) }]);
    } finally {
      setLoading(false);
      setInput("");
    }
  }

  return (
    <>
      <button className="mf-chat-launcher" onClick={() => setOpen((x) => !x)}>
        {open ? "Close chat" : "Chat stylist"}
      </button>

      {open ? (
        <aside className="mf-chat-panel">
          <header>
            <strong>ModernFashion Assistant</strong>
            <span>{loading ? "Typing..." : "Online"}</span>
          </header>

          <div className="mf-chat-messages">
            {history.map((m, idx) => (
              <div key={idx} className={`mf-chat-bubble ${m.role === "user" ? "is-user" : "is-bot"}`}>
                <p>{m.text}</p>
                {m.suggestions?.length ? (
                  <div className="mf-chat-suggestions">
                    {m.suggestions.map((s) => (
                      <button key={`${idx}-${s.payload}`} onClick={() => void sendMessage(s.label, s.payload)}>
                        {s.label}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            ))}
          </div>

          <form
            className="mf-chat-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!canSend) return;
              void sendMessage(input);
            }}
          >
            <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Hỏi về size, chất liệu, đơn hàng..." />
            <button type="submit" disabled={!canSend}>
              Send
            </button>
          </form>
        </aside>
      ) : null}
    </>
  );
}
