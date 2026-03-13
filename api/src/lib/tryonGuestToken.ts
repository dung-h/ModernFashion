import jwt from "jsonwebtoken";
import { appConfig } from "../config";

const TRYON_GUEST_TOKEN_TYPE = "tryon_guest";
const TRYON_GUEST_TOKEN_TTL_SEC = 60 * 60 * 24 * 14;

type TryOnGuestTokenPayload = {
  sub: string;
  type: typeof TRYON_GUEST_TOKEN_TYPE;
};

export function signTryOnGuestToken(userId: string): string {
  const payload: TryOnGuestTokenPayload = {
    sub: userId,
    type: TRYON_GUEST_TOKEN_TYPE,
  };
  return jwt.sign(payload, appConfig.jwtSecret, { expiresIn: TRYON_GUEST_TOKEN_TTL_SEC });
}

export function verifyTryOnGuestToken(raw: string): string | null {
  try {
    const payload = jwt.verify(raw, appConfig.jwtSecret) as Partial<TryOnGuestTokenPayload>;
    if (payload.type !== TRYON_GUEST_TOKEN_TYPE) {
      return null;
    }
    if (typeof payload.sub !== "string" || payload.sub.trim() === "") {
      return null;
    }
    return payload.sub;
  } catch {
    return null;
  }
}
