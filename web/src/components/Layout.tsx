import { Link, NavLink, Outlet } from "react-router-dom";
import { useTheme } from "../theme/theme-provider";
import { clearSession, getSessionUser } from "../lib/session";
import { useMemo, useState } from "react";
import { ChatbotWidget } from "./ChatbotWidget";

const navItems = [
  { to: "/", label: "Home" },
  { to: "/collection", label: "Collection" },
  { to: "/blog", label: "Journal" },
  { to: "/faq", label: "FAQ" },
  { to: "/try-on", label: "Try-on" },
  { to: "/track-order", label: "Track" },
  { to: "/admin", label: "Admin" },
];

export function Layout() {
  const { allThemes, themeKey, setThemeKey } = useTheme();
  const [session, setSession] = useState(() => getSessionUser());

  const initials = useMemo(() => {
    if (!session?.fullName) return "GU";
    return session.fullName
      .split(" ")
      .map((x) => x[0])
      .join("")
      .slice(0, 2)
      .toUpperCase();
  }, [session]);

  return (
    <div className="mf-app-shell">
      <header className="mf-topbar">
        <div className="mf-brand">
          <Link to="/">ModernFashion</Link>
          <span className="mf-subbrand">Luxury Editorial</span>
        </div>

        <nav className="mf-nav">
          {navItems.map((item) => (
            <NavLink key={item.to} to={item.to} className={({ isActive }) => (isActive ? "is-active" : "")}>
              {item.label}
            </NavLink>
          ))}
        </nav>

        <div className="mf-toolbar">
          <select value={themeKey} onChange={(e) => setThemeKey(e.target.value as any)}>
            {allThemes.map((theme) => (
              <option key={theme.key} value={theme.key}>
                {theme.label}
              </option>
            ))}
          </select>

          <Link to="/cart" className="mf-btn mf-btn-ghost">
            Cart
          </Link>

          {session ? (
            <button
              className="mf-avatar"
              title={`${session.fullName} (${session.role})`}
              onClick={() => {
                clearSession();
                setSession(null);
              }}
            >
              {initials}
            </button>
          ) : (
            <Link to="/auth" className="mf-btn">
              Sign in
            </Link>
          )}
        </div>
      </header>

      <main className="mf-main">
        <Outlet />
      </main>

      <footer className="mf-footer">
        <p>ModernFashion • Independent React stack • Powered by OpenClaw bridge</p>
      </footer>

      <ChatbotWidget />
    </div>
  );
}
