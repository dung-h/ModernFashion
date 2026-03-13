import path from "node:path";
import axios from "axios";
import { chromium } from "playwright-core";
import { appConfig } from "../config";
import {
  ensureDirectory,
  isGeminiSessionReady,
  resolveChromiumExecutablePath,
  resolveGeminiDebugDir,
  resolveGeminiStatePath,
} from "../lib/browserDemoRuntime";

const LOGIN_WAIT_MS = Math.max(5, Number(process.env.GEMINI_LOGIN_TIMEOUT_MIN || "20")) * 60 * 1000;

type BrowserLoginSession = {
  mode: "local_state" | "remote_cdp";
  page: import("playwright-core").Page;
  context: import("playwright-core").BrowserContext;
  browser: import("playwright-core").Browser;
  cleanup: () => Promise<void>;
};

async function main() {
  const statePath = resolveGeminiStatePath();
  const debugDir = ensureDirectory(path.join(resolveGeminiDebugDir(), "login"));
  const creds = readLoginCreds();
  const session = await createLoginSession();

  let challengeLogged = false;
  let lastHeartbeatAt = 0;
  try {
    const { context, page } = session;
    page.setDefaultTimeout(appConfig.tryOnBrowserNavTimeoutMs);
    await page.goto(appConfig.tryOnBrowserBaseUrl, { waitUntil: "domcontentloaded" });

    console.log(`[gemini-login] Browser opened in ${session.mode} mode.`);
    if (creds.enabled) {
      console.log("[gemini-login] Auto-login is enabled (credentials from env).");
      await attemptAutoLogin(page, creds.email, creds.password, debugDir);
    } else {
      console.log("[gemini-login] Auto-login credentials not provided.");
    }
    console.log("[gemini-login] You can continue manually if CAPTCHA/2FA is required.");
    console.log(`[gemini-login] Waiting for active session and will save state to: ${statePath}`);

    const deadline = Date.now() + LOGIN_WAIT_MS;
    while (Date.now() < deadline) {
      const pages = context.pages();
      for (const tab of pages) {
        if (await isGeminiSessionReady(tab)) {
          await context.storageState({ path: statePath });
          await tab.screenshot({ path: path.join(debugDir, "login-success.png"), fullPage: true }).catch(() => undefined);
          console.log("[gemini-login] Session detected and storage state saved.");
          await context.close();
          return;
        }
      }

      const activePage = page.isClosed() ? context.pages()[0] : page;
      if (activePage && !challengeLogged && (await isManualChallengeVisible(activePage))) {
        challengeLogged = true;
        console.log("[gemini-login] 2FA/CAPTCHA challenge detected. Please complete it manually.");
      }

      if (Date.now() - lastHeartbeatAt > 10_000) {
        lastHeartbeatAt = Date.now();
        await printHeartbeat(context);
      }
      await page.waitForTimeout(1500);
    }

    await dumpTimeoutDebug(context, debugDir);
    throw new Error(
      `Timed out waiting for Gemini login. Try again and complete login within ${Math.round(LOGIN_WAIT_MS / 60000)} minutes.`,
    );
  } finally {
    await session.cleanup().catch(() => undefined);
  }
}

async function createLoginSession(): Promise<BrowserLoginSession> {
  if (appConfig.tryOnBrowserCdpUrl) {
    const cdpUrl = await resolveCdpConnectUrl(appConfig.tryOnBrowserCdpUrl);
    const browser = await chromium.connectOverCDP(cdpUrl);
    const context = browser.contexts()[0];
    if (!context) {
      await browser.close().catch(() => undefined);
      throw new Error(`Remote Gemini browser is unavailable at ${appConfig.tryOnBrowserCdpUrl}`);
    }
    await pruneRemoteLoginTabs(context);
    const reusable = findReusableGeminiLoginTab(context);
    const page = reusable || (await context.newPage());
    const ownsPage = !reusable;
    return {
      mode: "remote_cdp",
      browser,
      context,
      page,
      cleanup: async () => {
        if (ownsPage) {
          await page.close().catch(() => undefined);
        }
        await pruneRemoteLoginTabs(context, ownsPage ? undefined : page);
        await browser.close().catch(() => undefined);
      },
    };
  }

  const executablePath = resolveChromiumExecutablePath();
  if (!executablePath) {
    throw new Error("Chromium executable not found. Install chromium or set TRYON_BROWSER_EXECUTABLE_PATH.");
  }

  const browser = await chromium.launch({
    executablePath,
    headless: false,
    args: ["--disable-dev-shm-usage", "--no-sandbox"],
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1200 },
  });
  const page = await context.newPage();
  return {
    mode: "local_state",
    browser,
    context,
    page,
    cleanup: async () => {
      await context.close().catch(() => undefined);
      await browser.close().catch(() => undefined);
    },
  };
}

function findReusableGeminiLoginTab(context: import("playwright-core").BrowserContext): import("playwright-core").Page | null {
  const tabs = [...context.pages()].reverse();
  for (const tab of tabs) {
    if (tab.isClosed()) {
      continue;
    }
    const currentUrl = safePageUrl(tab);
    if (isGeminiOrGoogleAuthUrl(currentUrl)) {
      return tab;
    }
  }
  return null;
}

async function pruneRemoteLoginTabs(
  context: import("playwright-core").BrowserContext,
  keepPage?: import("playwright-core").Page,
): Promise<void> {
  const keepSet = new Set<import("playwright-core").Page>();
  if (keepPage) {
    keepSet.add(keepPage);
  }
  const pages = context.pages().filter((tab) => !tab.isClosed());
  const geminiTabs = pages.filter((tab) => /https?:\/\/([a-z0-9-]+\.)?gemini\.google\.com\//i.test(safePageUrl(tab)));
  for (const tab of geminiTabs.slice(-Math.max(1, appConfig.tryOnBrowserKeepGeminiTabs))) {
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

  let remaining = context.pages().filter((tab) => !tab.isClosed());
  while (remaining.length > appConfig.tryOnBrowserMaxTabs) {
    const target = remaining.find((tab) => !keepSet.has(tab));
    if (!target) {
      break;
    }
    await target.close().catch(() => undefined);
    remaining = context.pages().filter((tab) => !tab.isClosed());
  }
}

function safePageUrl(page: import("playwright-core").Page): string {
  try {
    return page.url() || "";
  } catch {
    return "";
  }
}

function isGeminiOrGoogleAuthUrl(currentUrl: string): boolean {
  return (
    /https?:\/\/([a-z0-9-]+\.)?gemini\.google\.com\//i.test(currentUrl) ||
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

function readLoginCreds(): { enabled: boolean; email: string; password: string } {
  const email = (process.env.GEMINI_LOGIN_EMAIL || "").trim();
  const password = process.env.GEMINI_LOGIN_PASSWORD || "";
  return {
    enabled: email.length > 0 && password.length > 0,
    email,
    password,
  };
}

async function attemptAutoLogin(page: import("playwright-core").Page, email: string, password: string, debugDir: string): Promise<void> {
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
    await emailInput.fill(email);
    await clickGoogleNext(page);
    await page.waitForTimeout(1000);
    await page.screenshot({ path: path.join(debugDir, "login-email-submitted.png"), fullPage: true }).catch(() => undefined);
  }

  await handleAccountChooser(page, email);
  const passwordInput = page.locator('input[type="password"][name="Passwd"], input[type="password"]').first();
  if (await passwordInput.isVisible({ timeout: 1200 }).catch(() => false)) {
    await passwordInput.fill(password);
    await clickGoogleNext(page);
    await page.waitForTimeout(1000);
    await page.screenshot({ path: path.join(debugDir, "login-password-submitted.png"), fullPage: true }).catch(() => undefined);
  } else {
    await page.screenshot({ path: path.join(debugDir, "login-password-missing.png"), fullPage: true }).catch(() => undefined);
  }
}

async function handleAccountChooser(page: import("playwright-core").Page, email: string): Promise<void> {
  const emailPattern = new RegExp(email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  const chooser = page.getByText(emailPattern).first();
  if (await chooser.isVisible({ timeout: 900 }).catch(() => false)) {
    await chooser.click().catch(() => undefined);
    await page.waitForTimeout(600);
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

async function printHeartbeat(context: import("playwright-core").BrowserContext): Promise<void> {
  const pages = context.pages();
  const summaries: string[] = [];
  for (const tab of pages.slice(0, 4)) {
    const url = tab.url();
    const title = await tab.title().catch(() => "");
    summaries.push(`${truncate(url, 90)} | ${truncate(title, 48)}`);
  }
  console.log(`[gemini-login] heartbeat tabs=${pages.length} ${summaries.join(" || ")}`);
}

async function dumpTimeoutDebug(context: import("playwright-core").BrowserContext, debugDir: string): Promise<void> {
  const pages = context.pages();
  for (let i = 0; i < pages.length; i += 1) {
    const tab = pages[i];
    await tab
      .screenshot({
        path: path.join(debugDir, `login-timeout-tab-${i + 1}.png`),
        fullPage: true,
      })
      .catch(() => undefined);
  }
}

function truncate(value: string, max: number): string {
  if (!value) return "";
  if (value.length <= max) return value;
  return `${value.slice(0, max - 1)}…`;
}

async function resolveCdpConnectUrl(endpoint: string): Promise<string> {
  if (/^wss?:\/\//i.test(endpoint)) {
    return endpoint;
  }

  const normalized = endpoint.replace(/\/$/, "");
  const base = new URL(normalized);
  const candidates: string[] = [base.toString()];
  if (base.hostname === "modernfashion_gemini_browser") {
    const fallback = new URL(base.toString());
    fallback.hostname = "127.0.0.1";
    candidates.push(fallback.toString());
  }

  let lastError: unknown = null;
  for (const candidate of candidates) {
    const baseUrl = candidate.replace(/\/$/, "");
    const versionUrl = /\/json\/version$/i.test(baseUrl) ? baseUrl : `${baseUrl}/json/version`;
    try {
      const response = await axios.get(versionUrl, {
        timeout: 10000,
        headers: { "User-Agent": "ModernFashionGeminiLogin/1.0" },
      });
      const reported = response.data?.webSocketDebuggerUrl;
      if (typeof reported !== "string" || !reported) {
        continue;
      }
      const connectBase = new URL(baseUrl);
      const ws = new URL(reported);
      ws.protocol = connectBase.protocol === "https:" ? "wss:" : "ws:";
      ws.hostname = connectBase.hostname;
      ws.port = connectBase.port || ws.port;
      return ws.toString();
    } catch (error) {
      lastError = error;
    }
  }

  throw new Error(
    `Remote Gemini browser is unavailable at ${endpoint}${lastError ? ` (${String((lastError as Error).message || lastError)})` : ""}`,
  );
}

void main().catch((error) => {
  console.error("[gemini-login] failed", error);
  process.exit(1);
});
