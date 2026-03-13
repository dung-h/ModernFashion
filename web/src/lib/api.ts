import axios from "axios";
import { getAccessToken, getTryOnGuestToken, setTryOnGuestToken } from "./session";

const baseURL = (import.meta.env.VITE_API_BASE_URL as string | undefined) || "/api";

export const api = axios.create({
  baseURL,
  timeout: 20000,
});

api.interceptors.request.use((config) => {
  const token = getAccessToken();
  if (token) {
    config.headers = config.headers || {};
    config.headers.Authorization = `Bearer ${token}`;
  }

  const url = (config.url || "").toLowerCase();
  const isTryOnRequest = url.startsWith("/tryon");
  if (isTryOnRequest) {
    const guestToken = getTryOnGuestToken();
    if (guestToken) {
      config.headers = config.headers || {};
      config.headers["X-Tryon-Guest-Token"] = guestToken;
    }
  }

  return config;
});

api.interceptors.response.use((response) => {
  const maybeToken = response?.data?.data?.guestToken;
  if (typeof maybeToken === "string" && maybeToken.trim() !== "") {
    setTryOnGuestToken(maybeToken);
  }
  return response;
});

export function getErrorMessage(error: unknown): string {
  if (axios.isAxiosError(error)) {
    return (
      (error.response?.data as any)?.error ||
      (error.response?.data as any)?.message ||
      error.message ||
      "Request failed"
    );
  }
  if (error instanceof Error) {
    return error.message;
  }
  return "Unknown error";
}
