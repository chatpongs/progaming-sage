import { approveAll, CopilotClient } from "@github/copilot-sdk";
import type { ProviderConfig } from "@github/copilot-sdk";
import type { AppConfig } from "../config";
import type { Logger } from "../logger";
import type { CandidateFields } from "./parse";

export interface EvaluationResult {
  score: number;
  rationale: string;
}

export class EvaluationError extends Error {
  constructor(message: string, readonly retryable: boolean) {
    super(message);
    this.name = "EvaluationError";
  }
}

export const TRAINEE_SKILL_NAME = "trainee-evaluation";

const RESULT_RE = /<<<SAGE_RESULT>>>([\s\S]*?)<<<END_SAGE_RESULT>>>/;

function buildPrompt(candidate: CandidateFields, rawQaHtml: string): string {
  const missing =
    candidate.missingFields.length > 0
      ? `\nMissing/unparseable form fields: ${candidate.missingFields.join(", ")}. Mention these in the rationale.`
      : "";
  const warnings =
    candidate.warnings.length > 0
      ? `\nParser warnings: ${candidate.warnings.join(" | ")}`
      : "";

  return `Evaluate the following trainee candidate using the ${TRAINEE_SKILL_NAME} skill loaded in this session. Follow the skill's workflow and output contract exactly.

## Candidate (extracted from application form)
- Name: ${candidate.name || "(missing)"}
- Email: ${candidate.email || "(missing)"}
- Position applied for: ${candidate.position || "(missing)"}
- Internship period: ${candidate.period || "(missing)"}
- Tools they claim proficiency in: ${candidate.tools || "(missing)"}
- How they found ProGaming: ${candidate.source || "(missing)"}
- Awareness / expectations: ${candidate.awareness || "(missing)"}
- Resume URL: ${candidate.resumeUrl || "(missing)"}
- Portfolio URL: ${candidate.portfolioUrl || "(none provided)"}
- Source code / GitHub URL: ${candidate.repoUrl || "(none provided)"}
${missing}${warnings}

## Raw application Q&A (verbatim, from the task description)
${rawQaHtml}

Now evaluate this candidate per the skill instructions. Fetch and read the candidate's GitHub profile/repositories and resume document yourself. Then output the final result block.`;
}

function parseResult(text: string): EvaluationResult {
  const m = RESULT_RE.exec(text);
  if (!m) {
    throw new EvaluationError(
      `skill output did not contain a SAGE_RESULT block (got ${text.length} chars)`,
      false,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(m[1].trim());
  } catch (err) {
    throw new EvaluationError(`SAGE_RESULT block is not valid JSON: ${String(err)}`, false);
  }
  const obj = parsed as Record<string, unknown>;
  const score = Number(obj.score);
  const rationale = typeof obj.rationale === "string" ? obj.rationale.trim() : "";
  if (!Number.isFinite(score) || score < 0 || score > 100) {
    throw new EvaluationError(`skill returned invalid score: ${String(obj.score)}`, false);
  }
  if (!rationale) {
    throw new EvaluationError("skill returned an empty rationale", false);
  }
  return { score: Math.round(score), rationale };
}

/**
 * Run one trainee evaluation through the Copilot SDK with the
 * `trainee-evaluation` skill loaded. The skill instructs the agent to fetch
 * the GitHub profile and resume itself (its tools include URL fetching).
 */
export async function runTraineeEvaluation(
  config: AppConfig,
  candidate: CandidateFields,
  rawDescriptionHtml: string,
  log: Logger,
): Promise<EvaluationResult> {
  // BYOK: when a custom provider (e.g. the LiteLLM proxy) is configured, the
  // session talks to it directly and no GitHub/Copilot API auth is needed.
  // The model must be passed as `provider.modelId` (not top-level `model`) so
  // the runtime resolves agent config + wire model from the provider, not the
  // Copilot API. `wireApi: "completions"` selects the OpenAI Chat Completions
  // format spoken by the LiteLLM proxy. Do NOT append /v1 — the runtime builds
  // the API path internally from wireApi.
  let provider: ProviderConfig | undefined;
  if (config.copilot.providerBaseUrl) {
    provider = {
      type: "openai",
      baseUrl: config.copilot.providerBaseUrl,
      wireApi: "completions",
      apiKey: config.copilot.providerApiKey,
      modelId: config.copilot.model,
    };
  }
  const client = new CopilotClient({ logLevel: "debug" });
  await client.start();
  try {
    const session = await client.createSession({
      // Top-level model is only meaningful for the Copilot API (non-BYOK).
      // In BYOK mode the model is carried by provider.modelId.
      ...(!provider && { model: config.copilot.model }),
      provider,
      skillDirectories: [config.copilot.skillsDir],
      onPermissionRequest: approveAll,
      streaming: false,
    });
    try {
      const response = await session.sendAndWait(
        { prompt: buildPrompt(candidate, rawDescriptionHtml) },
        config.copilot.sessionTimeoutMs,
      );
      const content = response?.data?.content ?? "";
      if (!content) {
        throw new EvaluationError("Copilot session returned no assistant message", true);
      }
      const result = parseResult(content);
      log.info({ score: result.score, candidate: candidate.name }, "trainee evaluation completed");
      return result;
    } finally {
      await session.disconnect().catch((err) => log.warn({ err }, "session disconnect failed"));
    }
  } finally {
    await client.stop().catch((err) => log.warn({ err }, "copilot client stop failed"));
  }
}
