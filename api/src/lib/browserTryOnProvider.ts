import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import axios from "axios";
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from "playwright-core";
import { appConfig } from "../config";
import type { TryOnProvider, TryOnProviderInput, TryOnProviderResult } from "./tryOnProvider";
import type { TryOnGarmentType } from "./tryOnCatalog";
import {
  assertGeminiSessionStateExists,
  buildGeminiTryOnPrompt,
  ensureDirectory,
  isGeminiSessionReady,
  resolveChromiumExecutablePath,
  resolveGeminiDebugDir,
  resolveGeminiStatePath,
  toDataUrl,
} from "./browserDemoRuntime";

type MediaSnapshot = {
  selector: string;
  index: number;
  tagIndex: number;
  tag: string;
  src: string;
  area: number;
  width: number;
  height: number;
  left: number;
  top: number;
};

let autoLoginInFlight: Promise<{
  ready: boolean;
  attempted: boolean;
  reason?: string;
}> | null = null;
let lastAutoLoginStartedAtMs = 0;
let lastKnownSessionReadyAtMs = 0;

export class BrowserDemoTryOnProvider implements TryOnProvider {
  readonly name = "browser_demo";

  async checkReadiness(): Promise<{ ready: boolean; reason?: string; details?: Record<string, unknown> }> {
    if (!appConfig.tryOnBrowserCdpUrl) {
      try {
        const statePath = assertGeminiSessionStateExists();
        return {
          ready: true,
          details: {
            mode: "local_state",
            target: appConfig.tryOnBrowserBaseUrl,
            statePath,
            probe: "lightweight_state_check",
          },
        };
      } catch (error: any) {
        return {
          ready: false,
          reason: typeof error?.message === "string" ? error.message : "Try-on local session state is unavailable.",
          details: {
            mode: "local_state",
            target: appConfig.tryOnBrowserBaseUrl,
            probe: "lightweight_state_check",
          },
        };
      }
    }

    const remote = await probeRemoteGeminiReadiness().catch(() => null as Awaited<ReturnType<typeof probeRemoteGeminiReadiness>> | null);
    if (!remote) {
      return {
        ready: false,
        reason: "Try-on provider browser session is unavailable.",
        details: { target: appConfig.tryOnBrowserBaseUrl, cdpUrl: appConfig.tryOnBrowserCdpUrl || null },
      };
    }
    return remote;
  }

  async run(input: TryOnProviderInput): Promise<TryOnProviderResult> {
    if (!input.inputAssetPath) {
      throw new Error("Browser demo try-on requires a local uploaded user image");
    }
    if (!input.garmentAssetPath && !input.garmentImageUrl) {
      throw new Error("Browser demo try-on requires a garment image source");
    }

    const debugDir = ensureDirectory(path.join(resolveGeminiDebugDir(), input.jobId));
    const session = await createBrowserSession(debugDir);
    let garmentFile:
      | {
          path: string;
          cleanup?: () => Promise<void>;
          preprocessing?: string;
        }
      | null = null;

    try {
      garmentFile = await prepareGarmentFile({
        garmentImageUrl: input.garmentImageUrl,
        garmentAssetPath: input.garmentAssetPath,
        garmentType: input.garment?.garmentType,
        debugDir,
        context: session.context,
      });

      const { page } = session;
      let activePage = page;
      activePage.setDefaultTimeout(appConfig.tryOnBrowserNavTimeoutMs);

      await activePage.goto(appConfig.tryOnBrowserBaseUrl, { waitUntil: "domcontentloaded" });
      await dismissNoise(activePage);

      if (!(await isGeminiSessionReady(activePage))) {
        const readyTab = await findReadyGeminiTab(session.context);
        if (readyTab) {
          activePage = readyTab;
          activePage.setDefaultTimeout(appConfig.tryOnBrowserNavTimeoutMs);
          await activePage.bringToFront().catch(() => undefined);
          markSessionReady();
        } else {
          const autoLogin = await maybeAutoLoginGemini(debugDir, {
            waitForCompletionMs: appConfig.tryOnAutoLoginTimeoutMs,
            force: true,
          });
          if (autoLogin.ready) {
            markSessionReady();
            const postLoginTab = await findReadyGeminiTab(session.context);
            if (postLoginTab) {
              activePage = postLoginTab;
              activePage.setDefaultTimeout(appConfig.tryOnBrowserNavTimeoutMs);
              await activePage.bringToFront().catch(() => undefined);
            } else {
              await activePage.goto(appConfig.tryOnBrowserBaseUrl, { waitUntil: "domcontentloaded" }).catch(() => undefined);
              await dismissNoise(activePage);
            }
          }

          if (!(await isGeminiSessionReady(activePage))) {
            await activePage.screenshot({ path: path.join(debugDir, "session-missing.png"), fullPage: true }).catch(() => undefined);
            throw new Error(autoLogin.reason || buildSessionMissingMessage());
          }
        }
      }
      markSessionReady();

      if (isSessionRefreshDue()) {
        const refresh = await maybeAutoLoginGemini(debugDir, {
          waitForCompletionMs: Math.min(appConfig.tryOnAutoLoginTimeoutMs, 30000),
          force: true,
        });
        if (refresh.ready) {
          markSessionReady();
          const refreshedTab = await findReadyGeminiTab(session.context);
          if (refreshedTab) {
            activePage = refreshedTab;
            activePage.setDefaultTimeout(appConfig.tryOnBrowserNavTimeoutMs);
            await activePage.bringToFront().catch(() => undefined);
          }
          await activePage.goto(appConfig.tryOnBrowserBaseUrl, { waitUntil: "domcontentloaded" }).catch(() => undefined);
          await dismissNoise(activePage);
        }
      }

      await activePage.screenshot({ path: path.join(debugDir, "page-loaded.png"), fullPage: true }).catch(() => undefined);
      await uploadTryOnInputs(activePage, [input.inputAssetPath, garmentFile.path], debugDir);
      await activateImageGenerationMode(activePage, debugDir);
      await applyGeminiModelPreference(activePage, debugDir);

      const prompt = buildGeminiTryOnPrompt({
        garmentName: input.garment?.name,
        garmentType: input.garment?.garmentType,
        sizeHint: input.sizeHint,
        poseMode: input.poseMode,
        promptFocus: input.garment?.promptFocus,
      });

      const baselineMedia = await collectMediaSnapshots(activePage);
      await fillPrompt(activePage, prompt);
      await submitPrompt(activePage);
      await confirmImageGenerationRequest(activePage, debugDir);

      const result = await waitForGeneratedMedia(activePage, baselineMedia, debugDir);
      await activePage.screenshot({ path: path.join(debugDir, "final-page.png"), fullPage: true }).catch(() => undefined);

      return {
        previewUrl: result.dataUrl,
        metadata: {
          browserDemo: true,
          connectionMode: session.mode,
          target: appConfig.tryOnBrowserBaseUrl,
          statePath: session.statePath ?? null,
          cdpUrl: appConfig.tryOnBrowserCdpUrl || null,
          garmentImageUrl: input.garmentImageUrl,
          garmentAssetPath: input.garmentAssetPath || null,
          garmentReferencePath: garmentFile.path,
          garmentPreprocessing: garmentFile.preprocessing || "none",
          prompt,
          captureMode: result.captureMode,
          debugDir,
        },
      };
    } finally {
      await session.cleanup().catch(() => undefined);
      if (garmentFile?.cleanup) {
        await garmentFile.cleanup().catch(() => undefined);
      }
    }
  }
}

type BrowserSession = {
  mode: "local_state" | "remote_cdp";
  browser: Browser;
  context: BrowserContext;
  page: Page;
  statePath?: string;
  cleanup: () => Promise<void>;
};

async function createBrowserSession(debugDir: string): Promise<BrowserSession> {
  if (appConfig.tryOnBrowserCdpUrl) {
    const cdpConnectUrl = await resolveCdpConnectUrl(appConfig.tryOnBrowserCdpUrl);
    const browser = await chromium.connectOverCDP(cdpConnectUrl);
    const context = browser.contexts()[0];
    if (!context) {
      await browser.close().catch(() => undefined);
      throw new Error(`Remote Gemini browser is unavailable at ${appConfig.tryOnBrowserCdpUrl}`);
    }
    await pruneRemoteContextTabs(context, {
      maxTabs: appConfig.tryOnBrowserMaxTabs,
      keepGeminiTabs: appConfig.tryOnBrowserKeepGeminiTabs,
    });
    const reusablePage = await findPreferredGeminiTab(context, false);
    const page = reusablePage || (await context.newPage());
    const ownsPage = !reusablePage;
    await page.screenshot({ path: path.join(debugDir, "connected-cdp.png"), fullPage: true }).catch(() => undefined);
    return {
      mode: "remote_cdp",
      browser,
      context,
      page,
      cleanup: async () => {
        if (ownsPage) {
          await page.close().catch(() => undefined);
        }
        await pruneRemoteContextTabs(context, {
          maxTabs: appConfig.tryOnBrowserMaxTabs,
          keepGeminiTabs: appConfig.tryOnBrowserKeepGeminiTabs,
          keepPages: ownsPage ? undefined : [page],
        });
        await browser.close().catch(() => undefined);
      },
    };
  }

  const statePath = assertGeminiSessionStateExists();
  const executablePath = resolveChromiumExecutablePath();
  if (!executablePath) {
    throw new Error("Chromium executable not found. Install chromium in runtime image or set TRYON_BROWSER_EXECUTABLE_PATH.");
  }

  const browser = await chromium.launch({
    executablePath,
    headless: appConfig.tryOnBrowserHeadless,
    args: ["--disable-dev-shm-usage", "--no-sandbox"],
  });
  const context = await browser.newContext({
    storageState: statePath,
    acceptDownloads: true,
    viewport: { width: 1440, height: 1200 },
  });
  const page = await context.newPage();

  return {
    mode: "local_state",
    browser,
    context,
    page,
    statePath,
    cleanup: async () => {
      await context.close().catch(() => undefined);
      await browser.close().catch(() => undefined);
    },
  };
}

async function resolveCdpConnectUrl(endpoint: string): Promise<string> {
  if (/^wss?:\/\//i.test(endpoint)) {
    return endpoint;
  }

  const normalizedEndpoint = endpoint.replace(/\/$/, "");
  const versionUrl = /\/json\/version$/i.test(normalizedEndpoint)
    ? normalizedEndpoint
    : `${normalizedEndpoint}/json/version`;

  const response = await axios.get(versionUrl, {
    timeout: 10000,
    headers: { "User-Agent": "ModernFashionBrowserDemo/1.0" },
  });
  const reportedUrl = response.data?.webSocketDebuggerUrl;
  if (typeof reportedUrl !== "string" || !reportedUrl) {
    throw new Error(`Remote Gemini browser is unavailable at ${endpoint}`);
  }

  const connectBase = new URL(endpoint);
  const reported = new URL(reportedUrl);
  reported.protocol = connectBase.protocol === "https:" ? "wss:" : "ws:";
  reported.hostname = connectBase.hostname;
  reported.port = connectBase.port || reported.port;
  return reported.toString();
}

async function findReadyGeminiTab(context: BrowserContext): Promise<Page | null> {
  return findPreferredGeminiTab(context, true);
}

function buildSessionMissingMessage(): string {
  if (appConfig.tryOnBrowserCdpUrl) {
    return "Gemini session is not active in the remote browser. Complete the first login in the Gemini login desktop, then retry.";
  }
  return "Gemini session is not active. Run 'npm run tryon:browser:login' and sign in again.";
}

async function probeRemoteGeminiReadiness(): Promise<{
  ready: boolean;
  reason?: string;
  details?: Record<string, unknown>;
}> {
  const cdpConnectUrl = await resolveCdpConnectUrl(appConfig.tryOnBrowserCdpUrl as string);
  const browser = await chromium.connectOverCDP(cdpConnectUrl);
  try {
    const context = browser.contexts()[0];
    if (!context) {
      return {
        ready: false,
        reason: "Remote Gemini browser context is unavailable.",
        details: {
          mode: "remote_cdp",
          target: appConfig.tryOnBrowserBaseUrl,
          cdpUrl: appConfig.tryOnBrowserCdpUrl || null,
          probe: "lightweight_remote_probe",
        },
      };
    }

    await pruneRemoteContextTabs(context, {
      maxTabs: appConfig.tryOnBrowserMaxTabs,
      keepGeminiTabs: appConfig.tryOnBrowserKeepGeminiTabs,
    });

    const pages = context.pages().filter((page) => !page.isClosed());
    const geminiPages = pages.filter((page) => isGeminiRelatedUrl(safePageUrl(page)));
    const readyTab = await findReadyGeminiTabFast(context);
    if (readyTab) {
      markSessionReady();
      return {
        ready: true,
        details: {
          mode: "remote_cdp",
          target: appConfig.tryOnBrowserBaseUrl,
          cdpUrl: appConfig.tryOnBrowserCdpUrl || null,
          probe: "lightweight_remote_probe",
          openTabs: pages.length,
          geminiTabs: geminiPages.length,
        },
      };
    }

    return {
      ready: false,
      reason: buildSessionMissingMessage(),
      details: {
        mode: "remote_cdp",
        target: appConfig.tryOnBrowserBaseUrl,
        cdpUrl: appConfig.tryOnBrowserCdpUrl || null,
        probe: "lightweight_remote_probe",
        openTabs: pages.length,
        geminiTabs: geminiPages.length,
      },
    };
  } finally {
    await browser.close().catch(() => undefined);
  }
}

async function findPreferredGeminiTab(context: BrowserContext, requireReady: boolean): Promise<Page | null> {
  const tabs = [...context.pages()].reverse();
  for (const tab of tabs) {
    if (tab.isClosed()) {
      continue;
    }
    const currentUrl = safePageUrl(tab);
    if (!isGeminiRelatedUrl(currentUrl)) {
      continue;
    }
    if (!requireReady) {
      return tab;
    }
    if (await isGeminiSessionReady(tab)) {
      return tab;
    }
  }
  return null;
}

async function findReadyGeminiTabFast(context: BrowserContext): Promise<Page | null> {
  const tabs = [...context.pages()].reverse();
  for (const tab of tabs) {
    if (tab.isClosed()) {
      continue;
    }
    const currentUrl = safePageUrl(tab);
    if (!isGeminiRelatedUrl(currentUrl)) {
      continue;
    }
    if (await isGeminiSessionReadyFast(tab)) {
      return tab;
    }
  }
  return null;
}

async function isGeminiSessionReadyFast(page: Page): Promise<boolean> {
  const currentUrl = safePageUrl(page);
  if (!currentUrl || /accounts\.google\.com/i.test(currentUrl)) {
    return false;
  }

  try {
    return await page.evaluate(() => {
      const text = (document.body?.innerText || "").toLowerCase();
      if (text.includes("sign in to upload files")) {
        return false;
      }
      const hasPrompt = Boolean(
        document.querySelector('textarea, [contenteditable="true"], rich-textarea, [aria-label*="prompt" i], [aria-label*="message" i]'),
      );
      const hasSignInButton = Array.from(document.querySelectorAll("button, a")).some((node) => {
        const label = (node.textContent || "").trim().toLowerCase();
        return label === "sign in" || label === "đăng nhập";
      });
      return hasPrompt && !hasSignInButton;
    });
  } catch {
    return false;
  }
}

async function pruneRemoteContextTabs(
  context: BrowserContext,
  input: {
    maxTabs: number;
    keepGeminiTabs: number;
    keepPages?: Page[];
  },
): Promise<void> {
  const pages = context.pages().filter((page) => !page.isClosed());
  const keepSet = new Set<Page>(input.keepPages || []);
  const geminiTabs = pages.filter((page) => isGeminiRelatedUrl(safePageUrl(page)));
  for (const tab of geminiTabs.slice(-Math.max(1, input.keepGeminiTabs))) {
    keepSet.add(tab);
  }

  for (const tab of pages) {
    if (tab.isClosed() || keepSet.has(tab)) {
      continue;
    }
    const currentUrl = safePageUrl(tab);
    if (isBlankLikeUrl(currentUrl) || !isGeminiOrGoogleAuthUrl(currentUrl)) {
      await tab.close().catch(() => undefined);
    }
  }

  let remaining = context.pages().filter((page) => !page.isClosed());
  while (remaining.length > input.maxTabs) {
    const target = remaining.find((page) => !keepSet.has(page));
    if (!target) {
      break;
    }
    await target.close().catch(() => undefined);
    remaining = context.pages().filter((page) => !page.isClosed());
  }
}

function safePageUrl(page: Page): string {
  try {
    return page.url() || "";
  } catch {
    return "";
  }
}

function isGeminiRelatedUrl(currentUrl: string): boolean {
  return /https?:\/\/([a-z0-9-]+\.)?gemini\.google\.com\//i.test(currentUrl);
}

function isGeminiOrGoogleAuthUrl(currentUrl: string): boolean {
  return (
    isGeminiRelatedUrl(currentUrl) ||
    /https?:\/\/([a-z0-9-]+\.)?accounts\.google\.com\//i.test(currentUrl) ||
    /https?:\/\/([a-z0-9-]+\.)?myaccount\.google\.com\//i.test(currentUrl)
  );
}

function isBlankLikeUrl(currentUrl: string): boolean {
  if (!currentUrl) {
    return true;
  }
  return /^(about:blank|chrome:\/\/newtab\/|edge:\/\/newtab\/)$/i.test(currentUrl);
}

function readAutoLoginCreds(): { enabled: boolean; email: string; password: string } {
  const email = (process.env.GEMINI_LOGIN_EMAIL || "").trim();
  const password = process.env.GEMINI_LOGIN_PASSWORD || "";
  return {
    enabled: email.length > 0 && password.length > 0,
    email,
    password,
  };
}

async function maybeAutoLoginGemini(
  baseDebugDir: string,
  options?: {
    waitForCompletionMs?: number;
    force?: boolean;
  },
): Promise<{
  ready: boolean;
  attempted: boolean;
  reason?: string;
}> {
  const creds = readAutoLoginCreds();
  if (!appConfig.tryOnAutoLoginEnabled) {
    return { ready: false, attempted: false, reason: "Auto-login is disabled by TRYON_AUTO_LOGIN_ENABLED=false." };
  }
  if (!creds.enabled) {
    return { ready: false, attempted: false, reason: "Auto-login credentials are missing (GEMINI_LOGIN_EMAIL/PASSWORD)." };
  }

  const now = Date.now();
  const forced = Boolean(options?.force);
  const cooldownRemainingMs = appConfig.tryOnAutoLoginCooldownMs - (now - lastAutoLoginStartedAtMs);
  if (!forced && !autoLoginInFlight && cooldownRemainingMs > 0) {
    return {
      ready: false,
      attempted: false,
      reason: `Auto-login cooldown is active (${Math.ceil(cooldownRemainingMs / 1000)}s remaining).`,
    };
  }

  if (!autoLoginInFlight) {
    lastAutoLoginStartedAtMs = now;
    autoLoginInFlight = runAutoLoginGeminiSession({
      email: creds.email,
      password: creds.password,
      baseDebugDir,
    }).finally(() => {
      autoLoginInFlight = null;
    });
  }

  const waitForCompletionMs = Math.max(0, options?.waitForCompletionMs ?? appConfig.tryOnAutoLoginTimeoutMs);
  if (waitForCompletionMs === 0) {
    return {
      ready: false,
      attempted: true,
      reason: "Auto-login started in background.",
    };
  }

  const completed = await Promise.race([
    autoLoginInFlight.then((result) => result),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), waitForCompletionMs)),
  ]);
  if (completed) {
    return completed;
  }
  return {
    ready: false,
    attempted: true,
    reason: "Auto-login is in progress. Please retry shortly.",
  };
}

async function runAutoLoginGeminiSession(input: {
  email: string;
  password: string;
  baseDebugDir: string;
}): Promise<{ ready: boolean; attempted: boolean; reason?: string }> {
  const debugDir = ensureDirectory(path.join(input.baseDebugDir, `autologin-${Date.now()}`));
  const session = await createBrowserSession(debugDir).catch(() => null as BrowserSession | null);
  if (!session) {
    return { ready: false, attempted: true, reason: "Could not connect to browser session for auto-login." };
  }

  try {
    const { context, page } = session;
    page.setDefaultTimeout(Math.min(appConfig.tryOnBrowserNavTimeoutMs, 20000));
    await page.goto(appConfig.tryOnBrowserBaseUrl, { waitUntil: "domcontentloaded" });
    await dismissNoise(page);

    if (await isGeminiSessionReady(page)) {
      if (session.mode === "local_state") {
        await context.storageState({ path: resolveGeminiStatePath() }).catch(() => undefined);
      }
      markSessionReady();
      return { ready: true, attempted: false };
    }

    await attemptAutoLogin(page, input.email, input.password, debugDir);

    const deadline = Date.now() + appConfig.tryOnAutoLoginTimeoutMs;
    while (Date.now() < deadline) {
      const tabs = context.pages();
      for (const tab of tabs) {
        if (await isGeminiSessionReady(tab)) {
          if (session.mode === "local_state") {
            await context.storageState({ path: resolveGeminiStatePath() }).catch(() => undefined);
          }
          await tab.screenshot({ path: path.join(debugDir, "auto-login-success.png"), fullPage: true }).catch(() => undefined);
          markSessionReady();
          return { ready: true, attempted: true };
        }
      }

      const activePage = page.isClosed() ? context.pages()[0] : page;
      if (activePage && (await isManualChallengeVisible(activePage))) {
        await activePage.screenshot({ path: path.join(debugDir, "auto-login-manual-challenge.png"), fullPage: true }).catch(() => undefined);
        return {
          ready: false,
          attempted: true,
          reason: "Auto-login paused: manual verification (2FA/CAPTCHA) is required.",
        };
      }

      await page.waitForTimeout(1200);
    }

    await page.screenshot({ path: path.join(debugDir, "auto-login-timeout.png"), fullPage: true }).catch(() => undefined);
    return {
      ready: false,
      attempted: true,
      reason: `Auto-login timed out after ${Math.round(appConfig.tryOnAutoLoginTimeoutMs / 1000)}s.`,
    };
  } catch (error: any) {
    const reason = typeof error?.message === "string" ? error.message : "Auto-login execution failed.";
    return {
      ready: false,
      attempted: true,
      reason,
    };
  } finally {
    await session.cleanup().catch(() => undefined);
  }
}

function markSessionReady(): void {
  lastKnownSessionReadyAtMs = Date.now();
}

function isSessionRefreshDue(nowMs = Date.now()): boolean {
  if (!lastKnownSessionReadyAtMs) {
    return false;
  }
  return nowMs - lastKnownSessionReadyAtMs >= appConfig.tryOnSessionRefreshTtlMs;
}

async function prepareGarmentFile(input: {
  garmentImageUrl?: string | null;
  garmentAssetPath?: string;
  garmentType?: TryOnGarmentType;
  debugDir: string;
  context: BrowserContext;
}): Promise<{ path: string; cleanup?: () => Promise<void>; preprocessing?: string }> {
  const garmentType = input.garmentType || "unknown";
  if (input.garmentAssetPath) {
    const processed = await maybeCropGarmentReference({
      sourcePath: input.garmentAssetPath,
      garmentType,
      debugDir: input.debugDir,
      context: input.context,
      sourceHint: "asset",
    });
    if (processed) {
      return processed;
    }
    return { path: input.garmentAssetPath };
  }
  const garmentImageUrl = input.garmentImageUrl || "";
  const debugDir = input.debugDir;
  if (/^https?:\/\//i.test(garmentImageUrl)) {
    const response = await axios.get<ArrayBuffer>(garmentImageUrl, {
      responseType: "arraybuffer",
      timeout: 30000,
      headers: { "User-Agent": "ModernFashionBrowserDemo/1.0" },
    });
    const mimeType = String(response.headers["content-type"] || "image/jpeg").split(";")[0].trim().toLowerCase();
    const ext = mimeType.includes("png") ? ".png" : mimeType.includes("webp") ? ".webp" : ".jpg";
    const targetPath = path.join(debugDir, `garment${ext}`);
    await fsp.writeFile(targetPath, Buffer.from(response.data));
    const processed = await maybeCropGarmentReference({
      sourcePath: targetPath,
      garmentType,
      debugDir,
      context: input.context,
      sourceHint: "downloaded_url",
    });
    if (processed) {
      const previousCleanup = processed.cleanup;
      return {
        ...processed,
        cleanup: async () => {
          await previousCleanup?.();
          await fsp.unlink(targetPath).catch(() => undefined);
        },
      };
    }
    return {
      path: targetPath,
      cleanup: async () => {
        await fsp.unlink(targetPath).catch(() => undefined);
      },
    };
  }

  return { path: garmentImageUrl };
}

function guessMimeFromPath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".png") return "image/png";
  if (ext === ".webp") return "image/webp";
  return "image/jpeg";
}

function cropRatiosForGarmentType(
  garmentType: TryOnGarmentType,
): { x: number; y: number; w: number; h: number; label: string } | null {
  if (garmentType === "lower_body") {
    return { x: 0.14, y: 0.34, w: 0.72, h: 0.64, label: "lower-body" };
  }
  if (garmentType === "suit") {
    return { x: 0.1, y: 0.05, w: 0.8, h: 0.66, label: "suit-upper" };
  }
  return null;
}

async function maybeCropGarmentReference(input: {
  sourcePath: string;
  garmentType: TryOnGarmentType;
  debugDir: string;
  context: BrowserContext;
  sourceHint: string;
}): Promise<{ path: string; cleanup?: () => Promise<void>; preprocessing?: string } | null> {
  const ratios = cropRatiosForGarmentType(input.garmentType);
  if (!ratios) {
    return null;
  }

  const rawBuffer = await fsp.readFile(input.sourcePath);
  const mimeType = guessMimeFromPath(input.sourcePath);
  const dataUrl = toDataUrl(mimeType, rawBuffer);
  const cropPage = await input.context.newPage();
  try {
    const croppedDataUrl = await cropPage.evaluate(
      async (args: { src: string; x: number; y: number; w: number; h: number }) => {
        return await new Promise<string>((resolve, reject) => {
          const img = new Image();
          img.onload = () => {
            const sx = Math.max(0, Math.floor(img.naturalWidth * args.x));
            const sy = Math.max(0, Math.floor(img.naturalHeight * args.y));
            const sw = Math.max(8, Math.floor(img.naturalWidth * args.w));
            const sh = Math.max(8, Math.floor(img.naturalHeight * args.h));
            const clampedSw = Math.min(sw, img.naturalWidth - sx);
            const clampedSh = Math.min(sh, img.naturalHeight - sy);
            const canvas = document.createElement("canvas");
            canvas.width = clampedSw;
            canvas.height = clampedSh;
            const ctx = canvas.getContext("2d");
            if (!ctx) {
              reject(new Error("Canvas context unavailable"));
              return;
            }
            ctx.drawImage(img, sx, sy, clampedSw, clampedSh, 0, 0, clampedSw, clampedSh);
            resolve(canvas.toDataURL("image/png"));
          };
          img.onerror = () => reject(new Error("Failed to decode garment image"));
          img.src = args.src;
        });
      },
      { src: dataUrl, x: ratios.x, y: ratios.y, w: ratios.w, h: ratios.h },
    );

    const commaIndex = croppedDataUrl.indexOf(",");
    if (commaIndex < 0) {
      return null;
    }
    const croppedBuffer = Buffer.from(croppedDataUrl.slice(commaIndex + 1), "base64");
    const croppedPath = path.join(input.debugDir, `garment-crop-${ratios.label}.png`);
    await fsp.writeFile(croppedPath, croppedBuffer);

    return {
      path: croppedPath,
      preprocessing: `crop:${ratios.label}:${input.sourceHint}`,
      cleanup: async () => {
        await fsp.unlink(croppedPath).catch(() => undefined);
      },
    };
  } catch {
    return null;
  } finally {
    await cropPage.close().catch(() => undefined);
  }
}

async function dismissNoise(page: Page): Promise<void> {
  const candidateTexts = [/got it/i, /dismiss/i, /no thanks/i, /not now/i, /understood/i];
  for (const pattern of candidateTexts) {
    try {
      const button = page.getByRole("button", { name: pattern }).first();
      if (await button.isVisible({ timeout: 800 })) {
        await button.click().catch(() => undefined);
      }
    } catch {
      // ignore
    }
  }
}

async function uploadTryOnInputs(page: Page, filePaths: string[], debugDir: string): Promise<void> {
  const expectedCount = filePaths.length;
  const directInput = page.locator('input[type="file"]').first();
  if (await directInput.count()) {
    await directInput.setInputFiles(filePaths);
    await assertUploadedFilePreviews(page, expectedCount, debugDir, "direct-input");
    return;
  }

  await page.screenshot({ path: path.join(debugDir, "upload-start.png"), fullPage: true }).catch(() => undefined);
  await unlockGeminiUploadUi(page);
  await clearUploadedFilePreviews(page);
  await page.screenshot({ path: path.join(debugDir, "upload-unlocked.png"), fullPage: true }).catch(() => undefined);

  if (await chooseFilesFromGeminiUploadMenu(page, filePaths)) {
    await assertUploadedFilePreviews(page, expectedCount, debugDir, "upload-menu");
    await page.screenshot({ path: path.join(debugDir, "upload-complete.png"), fullPage: true }).catch(() => undefined);
    return;
  }

  const buttonPatterns = [/upload/i, /add files/i, /add photos/i, /insert/i, /plus/i];
  for (const pattern of buttonPatterns) {
    try {
      const button = page.getByRole("button", { name: pattern }).first();
      if (!(await button.isVisible({ timeout: 1000 }))) {
        continue;
      }
      const chooserPromise = page.waitForEvent("filechooser", { timeout: 5000 });
      await button.click();
      const chooser = await chooserPromise;
      await chooser.setFiles(filePaths);
      await assertUploadedFilePreviews(page, expectedCount, debugDir, "fallback-filechooser");
      return;
    } catch {
      // try next button
    }
  }

  throw new Error("Could not find a file upload control on the Gemini page");
}

async function unlockGeminiUploadUi(page: Page): Promise<void> {
  const composer = await findRawComposer(page);

  await composer.click().catch(() => undefined);
  await page.waitForTimeout(300);
}

async function chooseFilesFromGeminiUploadMenu(page: Page, filePaths: string[]): Promise<boolean> {
  const menuItem = page
    .locator('mat-list-item, .mat-mdc-list-item, [role="menuitem"]')
    .filter({ hasText: /tải tệp lên|upload files?/i })
    .first();

  const toggle = page
    .locator('button.upload-card-button, button[aria-label*="tải tệp" i], button[aria-label*="upload file" i]')
    .first();

  if (!(await toggle.count())) {
    await page.waitForTimeout(1200);
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (await menuItem.count()) {
      const visible = await menuItem.isVisible().catch(() => false);
      if (visible) {
        break;
      }
    }

    if (!(await toggle.count())) {
      await page.waitForTimeout(800);
      continue;
    }

    const ariaLabel = (await toggle.getAttribute("aria-label")) || "";
    if (/mở|open/i.test(ariaLabel) || !(await menuItem.isVisible().catch(() => false))) {
      await toggle.click({ timeout: 5000 }).catch(() => undefined);
      await page.waitForTimeout(800);
    }
  }

  if (!(await menuItem.count()) || !(await menuItem.isVisible().catch(() => false))) {
    return false;
  }

  const chooserPromise = page.waitForEvent("filechooser", { timeout: 8000 });
  await menuItem.click({ timeout: 5000 });
  const chooser = await chooserPromise;
  await chooser.setFiles(filePaths);
  await page.waitForTimeout(1500);
  return true;
}

async function waitForUploadedFilePreviews(page: Page, expectedCount: number): Promise<void> {
  const deadline = Date.now() + 16000;
  while (Date.now() < deadline) {
    const currentCount = await countUploadedFilePreviews(page);
    if (currentCount >= expectedCount) {
      return;
    }
    await page.waitForTimeout(500);
  }
}

async function clearUploadedFilePreviews(page: Page): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    const currentCount = await countUploadedFilePreviews(page);
    if (currentCount <= 0) {
      return;
    }
    const removeButton = page
      .locator(UPLOAD_REMOVE_BUTTON_SELECTORS.join(", "))
      .first();
    if (!(await removeButton.count()) || !(await removeButton.isVisible().catch(() => false))) {
      return;
    }
    await removeButton.click({ timeout: 2000 }).catch(() => undefined);
    await page.waitForTimeout(250);
  }
}

async function assertUploadedFilePreviews(
  page: Page,
  expectedCount: number,
  debugDir: string,
  phase: string,
): Promise<void> {
  await waitForUploadedFilePreviews(page, expectedCount);
  const currentCount = await countUploadedFilePreviews(page);
  if (currentCount >= expectedCount) {
    return;
  }

  const diagnostics = await collectUploadDiagnostics(page);
  await fsp
    .writeFile(path.join(debugDir, `upload-diagnostics-${phase}.json`), JSON.stringify(diagnostics, null, 2), "utf8")
    .catch(() => undefined);
  await page
    .screenshot({ path: path.join(debugDir, `upload-diagnostics-${phase}.png`), fullPage: true })
    .catch(() => undefined);
  throw new Error(
    `Gemini upload did not attach enough files (${currentCount}/${expectedCount}). Please ensure both user and garment images are attached before submit.`,
  );
}

async function countUploadedFilePreviews(page: Page): Promise<number> {
  const diagnostics = await collectUploadDiagnostics(page);
  return diagnostics.maxCount;
}

async function collectUploadDiagnostics(page: Page): Promise<{
  title: string;
  url: string;
  selectors: Record<string, number>;
  maxCount: number;
}> {
  const selectors = [...UPLOAD_REMOVE_BUTTON_SELECTORS];
  try {
    return await page.evaluate(
      ({ watchSelectors }) => {
        const selectorCounts: Record<string, number> = {};
        let maxCount = 0;
        for (const selector of watchSelectors) {
          const count = document.querySelectorAll(selector).length;
          selectorCounts[selector] = count;
          if (count > maxCount) {
            maxCount = count;
          }
        }
        return {
          title: document.title,
          url: window.location.href,
          selectors: selectorCounts,
          maxCount,
        };
      },
      { watchSelectors: selectors },
    );
  } catch {
    return {
      title: "",
      url: "",
      selectors: Object.fromEntries(selectors.map((selector) => [selector, 0])),
      maxCount: 0,
    };
  }
}

const UPLOAD_REMOVE_BUTTON_SELECTORS = [
  'button[aria-label*="Xoá tệp" i]',
  'button[aria-label*="Remove file" i]',
  'button[aria-label*="remove image" i]',
  'button[aria-label*="remove attachment" i]',
  'button[aria-label*="delete file" i]',
  'button[aria-label*="Xóa ảnh" i]',
  'button[aria-label*="delete image" i]',
  'button[aria-label*="remove" i][aria-label*="file" i]',
  'button[aria-label*="remove" i][aria-label*="image" i]',
];

async function attemptAutoLogin(
  page: import("playwright-core").Page,
  email: string,
  password: string,
  debugDir: string,
): Promise<void> {
  await handleAccountChooser(page, email);
  await clickIfVisible(page, [
    'a:has-text("Sign in")',
    'a:has-text("Đăng nhập")',
    'button:has-text("Sign in")',
    'button:has-text("Đăng nhập")',
  ]);
  await page.waitForTimeout(800);

  await handleAccountChooser(page, email);
  const emailInput = page.locator('input[type="email"], input[name="identifier"]').first();
  if (await emailInput.isVisible({ timeout: 1200 }).catch(() => false)) {
    await fillCredentialInput(page, emailInput, email);
    await clickGoogleNext(page);
    await page.waitForTimeout(1000);
    await page.screenshot({ path: path.join(debugDir, "auto-login-email-submitted.png"), fullPage: true }).catch(() => undefined);
  }

  await handleAccountChooser(page, email);
  const passwordInput = page.locator('input[type="password"][name="Passwd"], input[type="password"]').first();
  if (await passwordInput.isVisible({ timeout: 1200 }).catch(() => false)) {
    const filled = await fillCredentialInput(page, passwordInput, password);
    if (!filled) {
      await page.screenshot({ path: path.join(debugDir, "auto-login-password-fill-failed.png"), fullPage: true }).catch(() => undefined);
      return;
    }
    await clickGoogleNext(page);
    await page.waitForTimeout(1000);
    if (await isPasswordRequiredValidationVisible(page)) {
      await fillCredentialInput(page, passwordInput, password);
      await clickGoogleNext(page);
      await page.waitForTimeout(1000);
    }
    await page.screenshot({ path: path.join(debugDir, "auto-login-password-submitted.png"), fullPage: true }).catch(() => undefined);
    return;
  }

  await page.screenshot({ path: path.join(debugDir, "auto-login-password-missing.png"), fullPage: true }).catch(() => undefined);
}

async function fillCredentialInput(
  page: import("playwright-core").Page,
  locator: import("playwright-core").Locator,
  value: string,
): Promise<boolean> {
  await locator.click({ timeout: 1500 }).catch(() => undefined);
  await locator.fill("").catch(() => undefined);
  await locator.type(value, { delay: 40 }).catch(() => undefined);

  const current = await locator.inputValue().catch(() => "");
  if (current && current.length > 0) {
    return true;
  }

  await locator.pressSequentially(value, { delay: 40 }).catch(() => undefined);
  const afterSequential = await locator.inputValue().catch(() => "");
  if (afterSequential && afterSequential.length > 0) {
    return true;
  }

  await page.keyboard.type(value, { delay: 45 }).catch(() => undefined);
  const afterKeyboard = await locator.inputValue().catch(() => "");
  return Boolean(afterKeyboard && afterKeyboard.length > 0);
}

async function isPasswordRequiredValidationVisible(page: import("playwright-core").Page): Promise<boolean> {
  const cues = [/enter your password/i, /required/i, /nhập mật khẩu/i];
  for (const cue of cues) {
    const node = page.getByText(cue).first();
    if (await node.isVisible({ timeout: 500 }).catch(() => false)) {
      return true;
    }
  }
  return false;
}

async function handleAccountChooser(page: import("playwright-core").Page, email: string): Promise<void> {
  const emailPattern = new RegExp(email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  const cssEscapedEmail = email.replace(/["\\]/g, "\\$&");
  const chooserCandidates: Array<import("playwright-core").Locator> = [
    page.getByRole("button", { name: emailPattern }).first(),
    page.locator(`div[role="button"]:has-text("${cssEscapedEmail}")`).first(),
    page.locator(`li:has-text("${cssEscapedEmail}")`).first(),
    page.getByText(emailPattern).first(),
  ];
  for (const chooser of chooserCandidates) {
    if (await chooser.isVisible({ timeout: 1400 }).catch(() => false)) {
      await chooser.click().catch(() => undefined);
      await page.waitForTimeout(900);
      return;
    }
  }

  const signedOutRow = page
    .locator('div[role="button"]:has-text("Signed out"), li:has-text("Signed out")')
    .first();
  if (await signedOutRow.isVisible({ timeout: 900 }).catch(() => false)) {
    await signedOutRow.click().catch(() => undefined);
    await page.waitForTimeout(900);
    return;
  }

  const useAnother = page.getByText(/use another account|sử dụng tài khoản khác/i).first();
  if (await useAnother.isVisible({ timeout: 900 }).catch(() => false)) {
    await useAnother.click().catch(() => undefined);
    await page.waitForTimeout(600);
  }
}

async function clickGoogleNext(page: import("playwright-core").Page): Promise<void> {
  const labels = [/^next$/i, /^tiếp theo$/i, /^continue$/i];
  for (const label of labels) {
    const btn = page.getByRole("button", { name: label }).first();
    if (await btn.isVisible({ timeout: 900 }).catch(() => false)) {
      await btn.click().catch(() => undefined);
      return;
    }
  }
  await page.keyboard.press("Enter").catch(() => undefined);
}

async function clickIfVisible(page: import("playwright-core").Page, selectors: string[]): Promise<void> {
  for (const selector of selectors) {
    const locator = page.locator(selector).first();
    if (await locator.isVisible({ timeout: 900 }).catch(() => false)) {
      await locator.click().catch(() => undefined);
      return;
    }
  }
}

async function isManualChallengeVisible(page: import("playwright-core").Page): Promise<boolean> {
  const selectors = [
    'input[name="totpPin"]',
    'input[name="idvPin"]',
    'text=/2-step verification/i',
    "text=/verify it's you/i",
    "text=/xác minh/i",
    'iframe[src*="recaptcha"]',
  ];
  for (const selector of selectors) {
    const locator = page.locator(selector).first();
    if (await locator.isVisible({ timeout: 700 }).catch(() => false)) {
      return true;
    }
  }
  return false;
}

async function activateImageGenerationMode(page: Page, debugDir: string): Promise<void> {
  const imageChip = page.locator("button.card-zero-state").filter({ hasText: /tạo hình ảnh|create image/i }).first();
  if (!(await imageChip.count())) {
    return;
  }
  await imageChip.click({ timeout: 3000 }).catch(() => undefined);
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(debugDir, "image-mode.png"), fullPage: true }).catch(() => undefined);
}

async function applyGeminiModelPreference(page: Page, debugDir: string): Promise<void> {
  const hint = appConfig.tryOnGeminiModelHint;
  if (!hint) {
    return;
  }

  const patterns = buildModelHintPatterns(hint);
  if (!patterns.length) {
    return;
  }

  const pickerTriggers = [
    page.locator('button[aria-label*="model" i], button[aria-label*="mô hình" i]').first(),
    page.getByRole("button", { name: /nhanh|flash|pro|model|mô hình|gemini/i }).first(),
    page.locator('[role="button"][aria-haspopup="menu"], [role="button"][aria-haspopup="listbox"]').first(),
  ];

  let opened = false;
  for (const trigger of pickerTriggers) {
    if (!(await trigger.count())) {
      continue;
    }
    if (!(await trigger.isVisible({ timeout: 1200 }).catch(() => false))) {
      continue;
    }
    await trigger.click({ timeout: 2000 }).catch(() => undefined);
    await page.waitForTimeout(400);
    opened = await hasModelOptionVisible(page, patterns);
    if (opened) {
      break;
    }
  }

  if (!opened) {
    await page.keyboard.press("Escape").catch(() => undefined);
    await page.screenshot({ path: path.join(debugDir, "model-picker-not-found.png"), fullPage: true }).catch(() => undefined);
    return;
  }

  for (const pattern of patterns) {
    const option = page
      .locator('[role="option"], [role="menuitem"], button, div')
      .filter({ hasText: pattern })
      .first();
    if (!(await option.count())) {
      continue;
    }
    if (!(await option.isVisible({ timeout: 1000 }).catch(() => false))) {
      continue;
    }
    await option.click({ timeout: 2000 }).catch(() => undefined);
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(debugDir, "model-picker-selected.png"), fullPage: true }).catch(() => undefined);
    return;
  }

  await page.keyboard.press("Escape").catch(() => undefined);
  await page.screenshot({ path: path.join(debugDir, "model-picker-no-match.png"), fullPage: true }).catch(() => undefined);
}

async function hasModelOptionVisible(page: Page, patterns: RegExp[]): Promise<boolean> {
  for (const pattern of patterns) {
    const option = page
      .locator('[role="option"], [role="menuitem"], button, div')
      .filter({ hasText: pattern })
      .first();
    if ((await option.count()) && (await option.isVisible({ timeout: 500 }).catch(() => false))) {
      return true;
    }
  }
  return false;
}

function buildModelHintPatterns(rawHint: string): RegExp[] {
  const normalized = rawHint.toLowerCase().trim();
  const escaped = escapeRegex(rawHint.trim());
  const patterns: RegExp[] = [];
  if (escaped) {
    patterns.push(new RegExp(escaped, "i"));
  }

  if (normalized.includes("banana")) {
    patterns.push(
      /nano\s*banana/i,
      /banana\s*2/i,
      /gemini\s*2(\.0|\.5)?/i,
      /2(\.0|\.5)\s*(flash|pro)/i,
      /\bflash\b/i,
      /\bpro\b/i,
    );
  } else if (normalized.includes("2")) {
    patterns.push(/gemini\s*2(\.0|\.5)?/i, /2(\.0|\.5)\s*(flash|pro)/i);
  }

  return dedupePatterns(patterns);
}

function dedupePatterns(patterns: RegExp[]): RegExp[] {
  const seen = new Set<string>();
  const unique: RegExp[] = [];
  for (const item of patterns) {
    const key = `${item.source}::${item.flags}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    unique.push(item);
  }
  return unique;
}

function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function findRawComposer(page: Page): Promise<Locator> {
  const selectors = [
    '[role="textbox"]',
    'rich-textarea [contenteditable="true"]',
    '[contenteditable="true"]',
    '.initial-input-area-container',
    'textarea',
  ];
  for (const selector of selectors) {
    const locator = page.locator(selector).first();
    if (!(await locator.count())) {
      continue;
    }
    try {
      if (await locator.isVisible({ timeout: 800 })) {
        return locator;
      }
    } catch {
      // ignore
    }
  }

  throw new Error("Could not find Gemini raw composer");
}

async function fillPrompt(page: Page, prompt: string): Promise<void> {
  const composer = await findPromptComposer(page);
  await composer.click();
  try {
    await composer.fill("");
    await composer.fill(prompt);
  } catch {
    await page.keyboard.press("Control+A").catch(() => undefined);
    await page.keyboard.press("Meta+A").catch(() => undefined);
    await page.keyboard.insertText(prompt);
  }
}

async function findPromptComposer(page: Page): Promise<Locator> {
  const selectors = [
    '[role="textbox"]',
    'rich-textarea [contenteditable="true"]',
    '[contenteditable="true"][aria-label*="message" i]',
    '[contenteditable="true"][aria-label*="prompt" i]',
    '[contenteditable="true"]',
    'textarea',
  ];

  for (const selector of selectors) {
    const locator = page.locator(selector).first();
    try {
      if (await locator.isVisible({ timeout: 1200 })) {
        return locator;
      }
    } catch {
      // ignore
    }
  }

  throw new Error("Could not find Gemini prompt composer");
}

async function submitPrompt(page: Page): Promise<void> {
  const selectors = [
    'button[aria-label*="send" i]',
    'button[aria-label*="gửi" i]',
    'button[aria-label*="tin nhắn" i]',
    'button[aria-label*="message" i]',
    'button[title*="send" i]',
    'button[data-testid*="send" i]',
  ];
  for (const selector of selectors) {
    const locator = page.locator(selector).first();
    try {
      if (await locator.isVisible({ timeout: 1200 })) {
        await locator.click();
        return;
      }
    } catch {
      // ignore
    }
  }

  await page.keyboard.press("Control+Enter").catch(() => undefined);
  await page.keyboard.press("Meta+Enter").catch(() => undefined);
  await page.keyboard.press("Enter").catch(() => undefined);
}

async function confirmImageGenerationRequest(page: Page, debugDir: string): Promise<void> {
  await page.waitForTimeout(1200);
  await trySubmitFromStylePicker(page, debugDir);
}

async function trySubmitFromStylePicker(page: Page, debugDir: string): Promise<boolean> {
  const styleHeading = page
    .locator("h1, h2, div, span")
    .filter({ hasText: /hãy chọn một kiểu cho hình ảnh của bạn|choose a style for your image/i })
    .first();

  if (!(await styleHeading.count()) || !(await styleHeading.isVisible().catch(() => false))) {
    return false;
  }

  await page.screenshot({ path: path.join(debugDir, "image-style-picker.png"), fullPage: true }).catch(() => undefined);
  const beforeUrl = page.url();
  const preferredStyle = page
    .locator("image-generation-zero-state .template, .template-container .template")
    .filter({ hasText: /salon|đường băng|runway/i })
    .first();
  const sendButton = page
    .locator('button.send-button.submit, button[aria-label*="gửi tin nhắn" i], button[aria-label*="send message" i]')
    .first();

  for (let attempt = 0; attempt < 2; attempt += 1) {
    if ((await preferredStyle.count()) && (await preferredStyle.isVisible().catch(() => false))) {
      await preferredStyle.click({ timeout: 5000 }).catch(() => undefined);
      await page.waitForTimeout(400);
    }

    if ((await sendButton.count()) && (await sendButton.isVisible().catch(() => false))) {
      await sendButton.click({ timeout: 5000 }).catch(() => undefined);
    } else {
      await submitPrompt(page);
    }

    const transitioned = await Promise.race([
      page
        .waitForURL((url) => url.toString() !== beforeUrl && /\/app\/[^/]+$/i.test(url.toString()), {
          timeout: 8000,
        })
        .then(() => true)
        .catch(() => false),
      styleHeading
        .waitFor({ state: "hidden", timeout: 8000 })
        .then(() => true)
        .catch(() => false),
    ]);

    if (transitioned) {
      await page.screenshot({ path: path.join(debugDir, "image-style-submitted.png"), fullPage: true }).catch(() => undefined);
      return true;
    }
  }

  await page.waitForTimeout(1200);
  return false;
}

async function waitForGeneratedMedia(
  page: Page,
  baselineMedia: MediaSnapshot[],
  debugDir: string,
): Promise<{ dataUrl: string; captureMode: string }> {
  const started = Date.now();
  const baselineSignatures = new Set(baselineMedia.map(toMediaSignature));
  let stylePickerSubmitAttempts = 0;

  while (Date.now() - started < appConfig.tryOnBrowserResultTimeoutMs) {
    await page.waitForTimeout(appConfig.tryOnBrowserPostSubmitWaitMs);
    if (stylePickerSubmitAttempts < 4) {
      const styleHandled = await trySubmitFromStylePicker(page, debugDir);
      if (styleHandled) {
        stylePickerSubmitAttempts += 1;
        await page.waitForTimeout(1200);
      }
    }

    const blockedReason = await detectImageGenerationBlockedReason(page);
    if (blockedReason) {
      await page.screenshot({ path: path.join(debugDir, "result-image-generation-blocked.png"), fullPage: true }).catch(() => undefined);
      throw new Error(`Gemini image generation unavailable: ${blockedReason}`);
    }

    const current = await collectMediaSnapshots(page);
    const candidate = pickBestMediaCandidate(current, baselineSignatures, true);

    if (candidate) {
      const captured = await captureBestCandidate(page, candidate);
      const buffer = captured.buffer;
      await fsp.writeFile(path.join(debugDir, "result-candidate.png"), buffer);
      return {
        dataUrl: toDataUrl("image/png", buffer),
        captureMode: captured.captureMode,
      };
    }
  }

  const blockedReason = await detectImageGenerationBlockedReason(page);
  if (blockedReason) {
    await page.screenshot({ path: path.join(debugDir, "result-image-generation-blocked-timeout.png"), fullPage: true }).catch(() => undefined);
    throw new Error(`Gemini image generation unavailable: ${blockedReason}`);
  }

  const finalPassMedia = await collectMediaSnapshots(page);
  const bestVisible = pickBestMediaCandidate(finalPassMedia, baselineSignatures, false);
  if (bestVisible) {
    const captured = await captureBestCandidate(page, bestVisible).catch(() => undefined);
    const buffer = captured?.buffer;
    if (buffer) {
      await fsp.writeFile(path.join(debugDir, "result-best-visible-fallback.png"), buffer);
      return {
        dataUrl: toDataUrl("image/png", buffer),
        captureMode: captured.captureMode || "best_visible_media_fallback",
      };
    }
  }

  const main = page.locator("main").first();
  if (await main.count()) {
    const buffer = await main.screenshot({ animations: "disabled" }).catch(() => undefined);
    if (buffer) {
      await fsp.writeFile(path.join(debugDir, "result-main-fallback.png"), buffer);
      return {
        dataUrl: toDataUrl("image/png", buffer),
        captureMode: "main_fallback_screenshot",
      };
    }
  }

  const pageShot = await page.screenshot({ fullPage: true, animations: "disabled" });
  await fsp.writeFile(path.join(debugDir, "result-page-fallback.png"), pageShot);
  return {
    dataUrl: toDataUrl("image/png", pageShot),
    captureMode: "page_fallback_screenshot",
  };
}

async function detectImageGenerationBlockedReason(page: Page): Promise<string | null> {
  try {
    const text = await page.evaluate(() => (document.body?.innerText || "").replace(/\s+/g, " ").trim());
    if (!text) {
      return null;
    }

    const patterns: Array<{ re: RegExp; reason: string }> = [
      { re: /can't seem to create any for you right now/i, reason: "provider refused image generation for this session" },
      { re: /image creation isn't available/i, reason: "image creation not available in current account/region" },
      { re: /are you signed in\?/i, reason: "account is not fully signed in for image generation" },
      { re: /cannot create images?/i, reason: "model reported image creation unavailable" },
      { re: /không thể tạo (ảnh|hình)/i, reason: "model reported it cannot create images" },
      { re: /không.*khả dụng.*(khu vực|location)/i, reason: "image generation not available in current location/region" },
    ];

    for (const item of patterns) {
      if (item.re.test(text)) {
        return item.reason;
      }
    }
    return null;
  } catch {
    return null;
  }
}

async function captureBestCandidate(page: Page, candidate: MediaSnapshot): Promise<{ buffer: Buffer; captureMode: string }> {
  const ratio = candidate.width / Math.max(1, candidate.height);
  const looksLikeTriptychPanel = ratio >= 1.28 && candidate.width >= 360 && candidate.height >= 220;
  if (looksLikeTriptychPanel) {
    const viewport = page.viewportSize() || {
      width: Math.max(1600, candidate.left + candidate.width + 64),
      height: Math.max(1400, candidate.top + candidate.height + 64),
    };
    const clip = buildMiddlePanelClip(candidate, viewport.width, viewport.height);
    const cropped = await page.screenshot({ clip, animations: "disabled" }).catch(() => undefined);
    if (cropped) {
      return {
        buffer: cropped,
        captureMode: `${candidate.tag}_middle_panel_crop`,
      };
    }
  }

  const locator = page.locator(candidate.selector).first();
  const buffer = await locator.screenshot({ animations: "disabled" });
  return {
    buffer,
    captureMode: `${candidate.tag}_element_screenshot`,
  };
}

function buildMiddlePanelClip(candidate: MediaSnapshot, viewportWidth: number, viewportHeight: number): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  const horizontalInset = Math.max(0, Math.round(candidate.width * 0.03));
  const verticalInset = Math.max(0, Math.round(candidate.height * 0.02));
  const innerLeft = candidate.left + horizontalInset;
  const innerTop = candidate.top + verticalInset;
  const innerWidth = Math.max(1, candidate.width - horizontalInset * 2);
  const innerHeight = Math.max(1, candidate.height - verticalInset * 2);

  const thirdWidth = Math.max(1, Math.floor(innerWidth / 3));
  const middleX = innerLeft + thirdWidth;

  const x = Math.max(0, Math.min(viewportWidth - 2, middleX));
  const y = Math.max(0, Math.min(viewportHeight - 2, innerTop));
  const width = Math.max(2, Math.min(thirdWidth, viewportWidth - x));
  const height = Math.max(2, Math.min(innerHeight, viewportHeight - y));
  return { x, y, width, height };
}

async function collectMediaSnapshots(page: Page): Promise<MediaSnapshot[]> {
  return page.evaluate(() => {
    const snapshots: Array<{
      selector: string;
      index: number;
      tagIndex: number;
      tag: string;
      src: string;
      area: number;
      width: number;
      height: number;
      left: number;
      top: number;
    }> = [];
    let runningIndex = 0;
    const visualElements = Array.from(document.querySelectorAll("img, canvas"));
    for (let index = 0; index < visualElements.length; index += 1) {
      const el = visualElements[index] as Element;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      const visible = rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
      if (!visible) {
        continue;
      }
      const tag = el.tagName.toLowerCase();
      const src =
        tag === "img"
          ? ((el as HTMLImageElement).currentSrc || (el as HTMLImageElement).src || "")
          : `canvas:${Math.round(rect.width)}x${Math.round(rect.height)}`;
      const snapId = `mf-media-${tag}-${runningIndex}`;
      runningIndex += 1;
      el.setAttribute("data-mf-media-snap", snapId);
      snapshots.push({
        selector: `[data-mf-media-snap="${snapId}"]`,
        index: runningIndex,
        tagIndex: index,
        tag,
        src,
        area: Math.round(rect.width * rect.height),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        left: Math.round(rect.left),
        top: Math.round(rect.top),
      });
    }

    const backgroundElements = Array.from(document.querySelectorAll("div, span, figure, article, section"));
    for (let index = 0; index < backgroundElements.length; index += 1) {
      const el = backgroundElements[index] as Element;
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      const bgImage = style.backgroundImage || "";
      if (!bgImage || bgImage === "none" || !bgImage.includes("url(")) {
        continue;
      }
      const visible = rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
      if (!visible) {
        continue;
      }
      const snapId = `mf-media-background-${runningIndex}`;
      runningIndex += 1;
      el.setAttribute("data-mf-media-snap", snapId);
      snapshots.push({
        selector: `[data-mf-media-snap="${snapId}"]`,
        index: runningIndex,
        tagIndex: index,
        tag: "background",
        src: bgImage,
        area: Math.round(rect.width * rect.height),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        left: Math.round(rect.left),
        top: Math.round(rect.top),
      });
    }

    const normalized: typeof snapshots = [];
    for (let index = 0; index < snapshots.length; index += 1) {
      const item = snapshots[index];
      const el = document.querySelector(item.selector);
      if (!el) {
        continue;
      }
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      const visible = rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
      if (!visible) {
        continue;
      }
      normalized.push({
        selector: item.selector,
        index,
        tagIndex: item.tagIndex,
        tag: item.tag,
        src: item.src,
        area: Math.round(rect.width * rect.height),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        left: Math.round(rect.left),
        top: Math.round(rect.top),
      });
    }
    return normalized;
  }) as Promise<MediaSnapshot[]>;
}

function pickBestMediaCandidate(
  media: MediaSnapshot[],
  baselineSignatures: Set<string>,
  preferNew: boolean,
): MediaSnapshot | undefined {
  const normalized = media.filter((item) => {
    if (item.width < 260 || item.height < 180 || item.area < 45000) {
      return false;
    }
    if (
      item.src.includes("gstatic.com") ||
      item.src.includes("avatar") ||
      item.src.includes("profile_photo") ||
      item.src.includes("sparkle")
    ) {
      return false;
    }
    return true;
  });

  const prioritized = preferNew
    ? normalized.filter((item) => !baselineSignatures.has(toMediaSignature(item)))
    : normalized;

  const pool = prioritized.length > 0 ? prioritized : normalized;
  if (pool.length === 0) {
    return undefined;
  }

  const viewportCenterX = 720;
  const viewportCenterY = 560;
  const sorted = [...pool].sort((a, b) => scoreMedia(b, viewportCenterX, viewportCenterY) - scoreMedia(a, viewportCenterX, viewportCenterY));
  return sorted[0];
}

function scoreMedia(item: MediaSnapshot, centerX: number, centerY: number): number {
  const itemCenterX = item.left + item.width / 2;
  const itemCenterY = item.top + item.height / 2;
  const distance = Math.abs(itemCenterX - centerX) + Math.abs(itemCenterY - centerY);
  const centerBonus = Math.max(0, 600 - distance);
  const aspect = item.width / Math.max(1, item.height);
  const aspectBonus = aspect >= 0.55 && aspect <= 2.2 ? 160 : 0;
  return item.area + centerBonus + aspectBonus;
}

function toMediaSignature(item: MediaSnapshot): string {
  return `${item.tag}:${item.src}:${item.area}:${item.width}x${item.height}`;
}
