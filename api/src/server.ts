import compression from "compression";
import cors from "cors";
import express, { type Request } from "express";
import helmet from "helmet";
import morgan from "morgan";
import { appConfig } from "./config";
import { prisma } from "./lib/prisma";
import { optionalAuth } from "./middleware/auth";
import { correlationIdMiddleware } from "./middleware/correlationId";
import { apiRouter } from "./routes";

const app = express();

app.set("trust proxy", true);
app.use(helmet());
app.use(
  cors({
    origin: appConfig.corsOrigin === "*" ? true : appConfig.corsOrigin,
    credentials: true,
  }),
);
app.use(express.json({ limit: "4mb" }));
app.use(compression());
app.use(correlationIdMiddleware);
morgan.token("cid", (req: Request) => req.correlationId || "-");
app.use(morgan(':method :url :status :res[content-length] - :response-time ms cid=:cid'));
app.use(optionalAuth);

app.get(["/health", "/api/health"], (_req, res) => {
  res.json({ ok: true, service: "modernfashion-api" });
});

app.get(["/health/ready", "/api/health/ready"], async (_req, res) => {
  const now = new Date();
  try {
    const [dbPing, queuedImageJobs, failedImageJobs, activeReservations, staleActiveReservations] = await Promise.all([
      prisma.$queryRaw`SELECT 1`,
      prisma.imageGenerationJob.count({ where: { status: "queued" } }),
      prisma.imageGenerationJob.count({ where: { status: "failed" } }),
      prisma.inventoryReservation.count({ where: { status: "active", expiresAt: { gt: now } } }),
      prisma.inventoryReservation.count({ where: { status: "active", expiresAt: { lte: now } } }),
    ]);

    const checks = {
      db: Array.isArray(dbPing),
      imageJobs: {
        queued: queuedImageJobs,
        failed: failedImageJobs,
      },
      reservations: {
        active: activeReservations,
        staleActive: staleActiveReservations,
      },
      process: {
        uptimeSec: Math.floor(process.uptime()),
        rssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
        heapUsedMb: Math.round(process.memoryUsage().heapUsed / (1024 * 1024)),
      },
    };

    const ok = checks.db && checks.reservations.staleActive < 1000;
    res.status(ok ? 200 : 503).json({ ok, service: "modernfashion-api", checks });
  } catch (error: any) {
    res.status(503).json({
      ok: false,
      service: "modernfashion-api",
      error: error?.message || "readiness check failed",
    });
  }
});

app.use("/api", apiRouter);

app.use((_req, res) => {
  res.status(404).json({ ok: false, error: "Not found" });
});

app.listen(appConfig.port, () => {
  console.log(`ModernFashion API listening on :${appConfig.port}`);
});
