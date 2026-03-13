import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

const CORRELATION_HEADER = "x-correlation-id";
const MAX_ID_LENGTH = 120;
const SAFE_ID_PATTERN = /^[A-Za-z0-9._:-]+$/;

function normalizeCorrelationId(value: string | undefined): string | null {
  if (!value) {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_ID_LENGTH) {
    return null;
  }
  if (!SAFE_ID_PATTERN.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export function correlationIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incoming = normalizeCorrelationId(req.header(CORRELATION_HEADER) || undefined);
  const correlationId = incoming || randomUUID();

  req.correlationId = correlationId;
  res.setHeader(CORRELATION_HEADER, correlationId);
  next();
}
