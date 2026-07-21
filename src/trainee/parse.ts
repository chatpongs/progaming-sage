export type Priority = "urgent" | "high" | "medium" | "low";

/**
 * Exact Google Form question titles written by the Apps Script into the task
 * description_html as <strong>{title}</strong><br>{answer} pairs.
 * These strings are the parsing anchors — keep them verbatim.
 */
export const FORM_FIELDS = {
  fullName: "ชื่อ-นามสกุล",
  email: "อีเมล",
  source: "นักศึกษารู้จักบริษัทโปรเกมมิ่งได้อย่างไร",
  period: "ช่วงเวลาในการฝึกงาน",
  position: "ตำแหน่งที่สมัคร",
  tools: "เครื่องมือที่นักศึกษามีความเชี่ยวชาญที่สุด เช่น ภาษาในการเขียนโปรแกรม หรือซอฟท์แวร์สำหรับงานกราฟิก",
  awareness:
    "นักศึกษารู้หรือไม่ว่างานหลักของ บริษัทโปรเกมมิ่งคืออะไร  และคาดหวังอะไรจากการฝึกงานกับเรา",
  resumeUrl: "ลิงค์สำหรับดาวน์โหลดหรือเปิดดู resume",
  portfolioUrl: "ลิงค์สำหรับดาวน์โหลดหรือเปิดดู Portfolio",
  repoUrl:
    "เฉพาะการสมัครฝึกงานด้านการพัฒนาซอฟท์แวร์ ทางบริษัทขอดูตัวอย่าง source code โดยให้นักศึกษากรอกลิงค์ไปยัง repository ที่เก็บ source code หรือโปรเจคตัวอย่าง",
} as const;

export interface CandidateFields {
  name: string;
  email: string;
  position: string;
  period: string;
  tools: string;
  source: string;
  awareness: string;
  resumeUrl: string;
  portfolioUrl: string;
  repoUrl: string;
  /** Titles of expected fields that were missing or empty in the description. */
  missingFields: string[];
  warnings: string[];
}

export function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number.parseInt(n, 10)))
    .replace(/&nbsp;/g, " ");
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]*>/g, "")).trim();
}

/** Normalize title text for matching: collapse all whitespace runs to a single space. */
export function normalizeTitle(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** Ordered list of {title, answerHtml} pairs from the Apps Script description format. */
export function parseQaPairs(descriptionHtml: string): Array<{ title: string; answerHtml: string }> {
  const pairs: Array<{ title: string; answerHtml: string }> = [];
  const re = /<strong>([\s\S]*?)<\/strong>\s*<br\s*\/?>/gi;
  const matches = [...descriptionHtml.matchAll(re)];
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const title = normalizeTitle(stripTags(m[1]));
    const start = (m.index ?? 0) + m[0].length;
    const end = i + 1 < matches.length ? (matches[i + 1].index ?? descriptionHtml.length) : descriptionHtml.length;
    pairs.push({ title, answerHtml: descriptionHtml.slice(start, end) });
  }
  return pairs;
}

function answerText(answerHtml: string): string {
  return stripTags(answerHtml.replace(/^(<br\s*\/?>\s*)+/i, "").replace(/(<br\s*\/?>\s*)+$/i, ""));
}

function firstUrl(text: string): string {
  const m = /https?:\/\/[^\s<>"'()]+/i.exec(text);
  return m ? m[0].replace(/[.,;)\]]+$/, "") : "";
}

export function classifyResumeUrl(url: string): { supported: boolean; reason: string } {
  if (!url) return { supported: false, reason: "no resume URL provided" };
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { supported: false, reason: "resume value is not a valid URL" };
  }
  const host = parsed.hostname.toLowerCase();
  const pathName = parsed.pathname.toLowerCase();
  if (host.endsWith("docs.google.com") || host.endsWith("drive.google.com")) {
    return { supported: true, reason: "Google Drive/Docs link" };
  }
  if (pathName.endsWith(".pdf")) return { supported: true, reason: "direct PDF link" };
  return {
    supported: false,
    reason: `unsupported resume host/format (${host}${pathName ? " — not a direct PDF" : ""})`,
  };
}

export function isGitHubUrl(url: string): boolean {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "") === "github.com";
  } catch {
    return false;
  }
}

/**
 * Extract candidate fields from a `Trainee - <Name>` task description produced
 * by the Google Apps Script. Tolerant of missing/extra fields — never throws.
 */
export function parseCandidateDescription(taskName: string, descriptionHtml: string): CandidateFields {
  const pairs = parseQaPairs(descriptionHtml);
  const byTitle = new Map<string, string>();
  for (const p of pairs) {
    if (!byTitle.has(p.title)) byTitle.set(p.title, p.answerHtml);
  }

  const warnings: string[] = [];
  const missingFields: string[] = [];

  const lookup = (title: string): string => {
    const norm = normalizeTitle(title);
    for (const [t, html] of byTitle) {
      if (t === norm) return answerText(html);
    }
    return "";
  };

  const required = (key: keyof typeof FORM_FIELDS, fallback = ""): string => {
    const value = lookup(FORM_FIELDS[key]);
    if (!value) missingFields.push(FORM_FIELDS[key]);
    return value || fallback;
  };

  const nameFromTask = /^Trainee\s*-\s*(.+)$/i.exec(taskName)?.[1]?.trim() ?? "";
  const name = required("fullName", nameFromTask);
  const email = required("email");
  const position = required("position");
  const period = lookup(FORM_FIELDS.period);
  const tools = lookup(FORM_FIELDS.tools);
  const source = lookup(FORM_FIELDS.source);
  const awareness = lookup(FORM_FIELDS.awareness);

  const resumeRaw = required("resumeUrl");
  const portfolioRaw = lookup(FORM_FIELDS.portfolioUrl);
  const repoRaw = lookup(FORM_FIELDS.repoUrl);

  const resumeUrl = firstUrl(resumeRaw);
  const portfolioUrl = firstUrl(portfolioRaw);
  const repoUrl = firstUrl(repoRaw);

  if (resumeRaw && !resumeUrl) warnings.push(`resume field has no URL: "${resumeRaw.slice(0, 100)}"`);
  if (resumeUrl) {
    const cls = classifyResumeUrl(resumeUrl);
    if (!cls.supported) warnings.push(`resume link may be unparsable by the agent: ${cls.reason}`);
  }
  if (repoRaw && !repoUrl) warnings.push(`source-code field has no URL: "${repoRaw.slice(0, 100)}"`);
  if (repoUrl && !isGitHubUrl(repoUrl)) {
    warnings.push(`source-code link is not github.com: ${repoUrl}`);
  }

  return {
    name,
    email,
    position,
    period,
    tools,
    source,
    awareness,
    resumeUrl,
    portfolioUrl,
    repoUrl,
    missingFields,
    warnings,
  };
}

/** Score banding per PRD §7.3 FR-21. */
export function scoreToPriority(score: number): Priority {
  if (score >= 85) return "urgent";
  if (score >= 70) return "high";
  if (score >= 40) return "medium";
  return "low";
}
