export type SessionUser = {
  id: string;
  email: string;
  fullName: string;
  role: "customer" | "admin";
};

const ACCESS_KEY = "mf_access_token";
const REFRESH_KEY = "mf_refresh_token";
const USER_KEY = "mf_user";
const TRYON_GUEST_KEY = "mf_tryon_guest_token";

export function getAccessToken(): string {
  return localStorage.getItem(ACCESS_KEY) || "";
}

export function getRefreshToken(): string {
  return localStorage.getItem(REFRESH_KEY) || "";
}

export function getSessionUser(): SessionUser | null {
  const raw = localStorage.getItem(USER_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as SessionUser;
  } catch {
    return null;
  }
}

export function setSession(data: { accessToken: string; refreshToken: string; user: SessionUser }) {
  localStorage.setItem(ACCESS_KEY, data.accessToken);
  localStorage.setItem(REFRESH_KEY, data.refreshToken);
  localStorage.setItem(USER_KEY, JSON.stringify(data.user));
}

export function clearSession() {
  localStorage.removeItem(ACCESS_KEY);
  localStorage.removeItem(REFRESH_KEY);
  localStorage.removeItem(USER_KEY);
}

export function getTryOnGuestToken(): string {
  return localStorage.getItem(TRYON_GUEST_KEY) || "";
}

export function setTryOnGuestToken(token: string) {
  const normalized = token.trim();
  if (!normalized) {
    return;
  }
  localStorage.setItem(TRYON_GUEST_KEY, normalized);
}

export function clearTryOnGuestToken() {
  localStorage.removeItem(TRYON_GUEST_KEY);
}
