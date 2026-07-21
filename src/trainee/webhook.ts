import { verifySecret, type AppConfig } from "../config";
import type { Logger } from "../logger";
import type { PlaneIssuePayload } from "../plane/types";
import { extractIssueEvent } from "../plane/types";
import { parseCandidateDescription } from "../trainee/parse";
import type { JobQueue } from "../trainee/queue";

export interface TraineeWebhookResult {
  status: number;
  body: Record<string, unknown>;
}

export interface TraineeHandlerDeps {
  config: AppConfig;
  queue: JobQueue;
  log: Logger;
}

/**
 * Handle POST /trainee. Always resolves with an HTTP result — the route should
 * never throw back at Plane, otherwise Plane would retry a poison payload.
 */
export async function handleTraineeWebhook(
  deps: TraineeHandlerDeps,
  args: { signature: string | undefined; body: unknown },
): Promise<TraineeWebhookResult> {
  const { config, queue, log } = deps;

  // FR-10: verify shared secret before any processing.
  if (!args.signature || !verifySecret(args.signature, config.plane.webhookSecretSha256)) {
    log.warn("trainee webhook rejected: invalid signature");
    return { status: 401, body: { error: "invalid signature" } };
  }

  const event = extractIssueEvent(args.body);
  if (!event) {
    log.info("trainee webhook ignored: unrecognized payload shape");
    return { status: 200, body: { ok: true, ignored: "unrecognized payload" } };
  }

  // FR-11: only issue-created events are processed; everything else is acked.
  if (event.entity !== "issue" || event.action !== "created") {
    log.info({ entity: event.entity, action: event.action }, "trainee webhook ignored: not an issue-created event");
    return { status: 200, body: { ok: true, ignored: `${event.entity}/${event.action}` } };
  }

  const issue: PlaneIssuePayload = event.issue;

  // FR-11A: only the Candidates project. The payload carries `project` as a UUID;
  // match on the configured project UUID, or on project_detail.identifier == CANDI
  // when the Plane version includes it.
  const identifier = issue.project_detail?.identifier ?? "";
  const matchesProject =
    (config.plane.candidatesProjectId !== "" && issue.project === config.plane.candidatesProjectId) ||
    (identifier !== "" && identifier === config.plane.candidatesProjectIdentifier);
  if (!matchesProject) {
    log.info({ project: issue.project, identifier }, "trainee webhook ignored: not the Candidates project");
    return { status: 200, body: { ok: true, ignored: "not candidates project" } };
  }

  // FR-11B: parse the Apps Script Q&A block. Parser never throws.
  const candidate = parseCandidateDescription(issue.name, issue.description_html ?? "");
  log.info(
    {
      issueId: issue.id,
      candidate: candidate.name,
      missingFields: candidate.missingFields,
      warnings: candidate.warnings,
    },
    "candidate parsed from task description",
  );

  // FR-16: queue the work and accept immediately; evaluation happens async.
  const enqueued = queue.enqueue({ issue, candidate });
  return {
    status: 202,
    body: { ok: true, accepted: true, deduplicated: !enqueued, issueId: issue.id },
  };
}
