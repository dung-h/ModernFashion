import bcrypt from "bcryptjs";
import { createHash } from "node:crypto";
import jwt from "jsonwebtoken";
import { appConfig } from "../config";

export type JwtPayload = {
  sub: string;
  role: "customer" | "admin";
  email: string;
};

export async function hashPassword(raw: string): Promise<string> {
  return bcrypt.hash(raw, 10);
}

export async function verifyPassword(raw: string, hashed: string): Promise<boolean> {
  return bcrypt.compare(raw, hashed);
}

export function signAccessToken(payload: JwtPayload): string {
  return jwt.sign(payload, appConfig.jwtSecret, { expiresIn: appConfig.jwtAccessTtlSec });
}

export function signRefreshToken(payload: JwtPayload): string {
  return jwt.sign(payload, appConfig.jwtSecret, { expiresIn: appConfig.jwtRefreshTtlSec });
}

export function verifyToken(token: string): JwtPayload {
  return jwt.verify(token, appConfig.jwtSecret) as JwtPayload;
}

export function hashOpaqueToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}
