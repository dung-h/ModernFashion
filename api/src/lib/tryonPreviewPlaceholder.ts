import { createHash } from "node:crypto";

type TryOnPreviewInput = {
  jobId: string;
  garmentName?: string | null;
  sizeHint?: string | null;
  poseMode?: string | null;
  width?: number;
  height?: number;
};

function safe(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function hashHue(seed: string): number {
  const hex = createHash("sha256").update(seed).digest("hex").slice(0, 8);
  const val = Number.parseInt(hex, 16);
  return val % 360;
}

function splitLines(input: string, maxChars = 24): string[] {
  const normalized = input.trim().replace(/\s+/g, " ");
  if (!normalized) return ["Selected Garment"];
  if (normalized.length <= maxChars) return [normalized];

  const words = normalized.split(" ");
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (next.length <= maxChars || current.length === 0) {
      current = next;
      continue;
    }
    lines.push(current);
    current = word;
    if (lines.length === 2) break;
  }
  if (current && lines.length < 3) lines.push(current);
  return lines.slice(0, 3);
}

export function buildTryOnPreviewPlaceholder(input: TryOnPreviewInput): string {
  const width = Math.max(720, input.width || 1080);
  const height = Math.max(960, input.height || 1350);
  const garmentName = (input.garmentName || "Selected Garment").trim();
  const size = (input.sizeHint || "Auto").trim();
  const pose = (input.poseMode || "Front").trim();
  const jobShort = input.jobId.slice(-8).toUpperCase();
  const hue = hashHue(`${input.jobId}|${garmentName}|${size}|${pose}`);
  const accentA = `hsl(${hue} 44% 64%)`;
  const accentB = `hsl(${(hue + 36) % 360} 52% 75%)`;
  const accentDark = `hsl(${(hue + 300) % 360} 26% 24%)`;

  const garmentLines = splitLines(garmentName).map((line) => safe(line));
  const garmentText = garmentLines
    .map(
      (line, index) =>
        `<text x="676" y="${398 + index * 42}" font-family="Inter, Arial, sans-serif" font-size="34" font-weight="600" fill="#1f2329">${line}</text>`,
    )
    .join("");

  const svg = `
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" fill="none">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="${width}" y2="${height}">
      <stop offset="0%" stop-color="${accentA}"/>
      <stop offset="100%" stop-color="${accentB}"/>
    </linearGradient>
    <linearGradient id="coat" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${accentDark}"/>
      <stop offset="100%" stop-color="#2b323d"/>
    </linearGradient>
  </defs>

  <rect width="${width}" height="${height}" fill="url(#bg)"/>
  <rect x="52" y="58" width="${width - 104}" height="${height - 116}" rx="42" fill="rgba(253,250,244,0.88)" stroke="rgba(255,255,255,0.5)"/>

  <text x="96" y="126" font-family="Inter, Arial, sans-serif" font-size="23" letter-spacing="3" fill="#5f6671">MODERNFASHION • VIRTUAL TRY-ON</text>
  <text x="96" y="170" font-family="Inter, Arial, sans-serif" font-size="54" font-weight="700" fill="#151a21">Preview Placeholder</text>
  <text x="96" y="212" font-family="Inter, Arial, sans-serif" font-size="26" fill="#586170">This is a style-aligned mock render (Phase v1).</text>

  <rect x="96" y="274" width="520" height="920" rx="30" fill="rgba(255,255,255,0.72)" stroke="rgba(75,84,96,0.2)"/>
  <circle cx="356" cy="428" r="82" fill="#d8c2ad"/>
  <path d="M258 548C258 499 298 459 348 459H364C414 459 454 499 454 548V872H258V548Z" fill="url(#coat)"/>
  <path d="M288 624C288 596 311 573 339 573H373C401 573 424 596 424 624V872H288V624Z" fill="#f0f2f5"/>
  <path d="M245 582L288 622V736L229 705C215 697 207 683 207 667C207 636 223 607 245 582Z" fill="url(#coat)"/>
  <path d="M467 582L424 622V736L483 705C497 697 505 683 505 667C505 636 489 607 467 582Z" fill="url(#coat)"/>
  <rect x="324" y="698" width="64" height="180" rx="18" fill="#10151b"/>
  <circle cx="356" cy="742" r="7" fill="#e7eaf0"/>
  <circle cx="356" cy="784" r="7" fill="#e7eaf0"/>
  <circle cx="356" cy="826" r="7" fill="#e7eaf0"/>

  <rect x="646" y="274" width="330" height="920" rx="30" fill="rgba(245,246,249,0.94)" stroke="rgba(75,84,96,0.22)"/>
  <text x="676" y="338" font-family="Inter, Arial, sans-serif" font-size="19" letter-spacing="1.6" fill="#68707b">SELECTED GARMENT</text>
  ${garmentText}

  <line x1="676" y1="560" x2="940" y2="560" stroke="rgba(43,50,61,0.2)" />
  <text x="676" y="620" font-family="Inter, Arial, sans-serif" font-size="20" letter-spacing="1.2" fill="#68707b">SIZE</text>
  <text x="676" y="660" font-family="Inter, Arial, sans-serif" font-size="32" font-weight="600" fill="#1f2329">${safe(size || "Auto")}</text>
  <text x="676" y="726" font-family="Inter, Arial, sans-serif" font-size="20" letter-spacing="1.2" fill="#68707b">POSE</text>
  <text x="676" y="766" font-family="Inter, Arial, sans-serif" font-size="32" font-weight="600" fill="#1f2329">${safe(pose || "Front")}</text>
  <text x="676" y="850" font-family="Inter, Arial, sans-serif" font-size="20" letter-spacing="1.2" fill="#68707b">JOB</text>
  <text x="676" y="892" font-family="Inter, Arial, sans-serif" font-size="28" font-weight="600" fill="#1f2329">#${safe(jobShort)}</text>

  <rect x="676" y="952" width="254" height="142" rx="20" fill="rgba(31,35,41,0.08)"/>
  <text x="696" y="1002" font-family="Inter, Arial, sans-serif" font-size="18" fill="#39414b">Rendering mode</text>
  <text x="696" y="1042" font-family="Inter, Arial, sans-serif" font-size="26" font-weight="700" fill="#1f2329">Placeholder v2</text>
</svg>`;

  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}
