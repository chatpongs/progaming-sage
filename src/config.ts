import { createHash, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface AppConfig {
  port: number;
  logLevel: string;
  plane: {
    baseUrl: string;
    workspaceSlug: string;
    webhookSecret: string;
    webhookSecretSha256: string;
    apiKey: string;
    /** Candidates project UUID — used to filter webhook events (payload carries project as UUID only). */
    candidatesProjectId: string;
    /** Candidates project identifier (e.g. CANDI) — matched if the payload carries project_detail.identifier. */
    candidatesProjectIdentifier: string;
  };
  copilot: {
    model: string;
    skillsDir: string;
    sessionTimeoutMs: number;
    /** Set when GITHUB_TOKEN is empty and the runtime may rely on baked-in CLI auth (container image). */
    allowCliAuth: boolean;
    /**
     * Custom OpenAI-compatible provider (BYOK) — e.g. the LiteLLM proxy at
     * pilot.progaming.cloud. When baseUrl is set, sessions are created with a
     * `provider` block and no GitHub/Copilot API auth is required.
     */
    providerBaseUrl: string;
    providerApiKey: string;
  };
  queue: {
    concurrency: number;
    maxAttempts: number;
    backoffBaseMs: number;
    backoffMaxMs: number;
  };
  stateFile: string;
  nodeEnv: string;
  alertWebhookUrl: string;
}

function readSecret(envName: string, fileEnvName: string): string {
  const filePath = process.env[fileEnvName];
  if (filePath) {
    return fs.readFileSync(filePath, "utf8").trim();
  }
  return (process.env[envName] ?? "").trim();
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const webhookSecret = readSecret("PLANE_WEBHOOK_SECRET", "PLANE_WEBHOOK_SECRET_FILE");
  const apiKey = readSecret("PLANE_API_KEY", "PLANE_API_KEY_FILE");
  const providerBaseUrl = (env.COPILOT_PROVIDER_BASE_URL ?? "").trim().replace(/\/+$/, "");
  const providerApiKey = readSecret("COPILOT_PROVIDER_API_KEY", "COPILOT_PROVIDER_API_KEY_FILE");
  const gitHubToken = (env.GITHUB_TOKEN ?? env.COPILOT_GITHUB_TOKEN ?? "").trim();
  const nodeEnv = env.NODE_ENV ?? "development";

  const missing: string[] = [];
  if (!webhookSecret) missing.push("PLANE_WEBHOOK_SECRET");
  if (!apiKey) missing.push("PLANE_API_KEY");
  if (providerBaseUrl) {
    // BYOK provider configured (e.g. LiteLLM proxy) — the proxy requires a key;
    // no GitHub token is needed in this mode.
    if (!providerApiKey) missing.push("COPILOT_PROVIDER_API_KEY (required when COPILOT_PROVIDER_BASE_URL is set)");
  } else if (!gitHubToken && nodeEnv === "production" && env.ALLOW_CLI_AUTH !== "true") {
    missing.push("GITHUB_TOKEN (or set COPILOT_PROVIDER_BASE_URL/API_KEY, or ALLOW_CLI_AUTH=true)");
  }
  if (missing.length > 0) {
    throw new Error(`Missing required configuration: ${missing.join(", ")}`);
  }

  return {
    port: Number.parseInt(env.PORT ?? "3000", 10),
    logLevel: env.LOG_LEVEL ?? "info",
    plane: {
      baseUrl: (env.PLANE_BASE_URL ?? "https://plan.progaming.co.th").replace(/\/+$/, ""),
      workspaceSlug: env.PLANE_WORKSPACE_SLUG ?? "progaming",
      webhookSecret,
      webhookSecretSha256: createHash("sha256").update(webhookSecret, "utf8").digest("hex"),
      apiKey,
      candidatesProjectId: (env.PLANE_CANDIDATES_PROJECT_ID ?? "").trim(),
      candidatesProjectIdentifier: (env.PLANE_CANDIDATES_PROJECT_IDENTIFIER ?? "CANDI").trim(),
    },
    copilot: {
      model: env.COPILOT_MODEL ?? "auto",
      skillsDir: env.SKILLS_DIR ?? path.join(process.cwd(), "skills"),
      sessionTimeoutMs: Number.parseInt(env.COPILOT_SESSION_TIMEOUT_MS ?? "300000", 10),
      allowCliAuth: env.ALLOW_CLI_AUTH === "true",
      providerBaseUrl,
      providerApiKey,
    },
    queue: {
      concurrency: Number.parseInt(env.QUEUE_CONCURRENCY ?? "1", 10),
      maxAttempts: Number.parseInt(env.QUEUE_MAX_ATTEMPTS ?? "3", 10),
      backoffBaseMs: Number.parseInt(env.QUEUE_BACKOFF_BASE_MS ?? "10000", 10),
      backoffMaxMs: Number.parseInt(env.QUEUE_BACKOFF_MAX_MS ?? "300000", 10),
    },
    stateFile: env.SAGE_STATE_FILE ?? path.join(process.cwd(), "data", "state.json"),
    nodeEnv,
    alertWebhookUrl: (env.ALERT_WEBHOOK_URL ?? "").trim(),
  };
}

/** Constant-time comparison of a candidate header value against a stored hash. */
function hashEquals(provided: string, expectedSha256Hex: string): boolean {
  const providedHash = createHash("sha256").update(provided, "utf8").digest();
  const expected = Buffer.from(expectedSha256Hex, "hex");
  return providedHash.length === expected.length && timingSafeEqual(providedHash, expected);
}

/**
 * Verify X-Plane-Signature. Plane versions differ in what they send: some send the
 * raw shared secret, others its SHA-256 hex digest. Accept either — both derive from
 * the secret. Pin to one mode after verifying against a real delivery if desired.
 */
export function verifySecret(provided: string, secretSha256Hex: string): boolean {
  if (!provided) return false;
  // Mode 1: header carries the raw secret.
  if (hashEquals(provided, secretSha256Hex)) return true;
  // Mode 2: header carries sha256(secret) hex — compare digests directly, constant-time.
  if (/^[0-9a-f]{64}$/i.test(provided)) {
    const a = Buffer.from(provided.toLowerCase(), "hex");
    const b = Buffer.from(secretSha256Hex, "hex");
    if (a.length === b.length && timingSafeEqual(a, b)) return true;
  }
  return false;
}
