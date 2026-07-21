import fs from "node:fs";
import path from "node:path";
import type { AppConfig } from "../config";
import type { Logger } from "../logger";
import { sendAlert } from "../alerts/notify";
import { PlaneClient, PlaneApiError } from "../plane/client";
import type { PlaneIssuePayload } from "../plane/types";
import { runTraineeEvaluation } from "./evaluate";
import { scoreToPriority, type CandidateFields } from "./parse";

export interface TraineeJob {
  issue: PlaneIssuePayload;
  candidate: CandidateFields;
}

interface PersistedState {
  processed: Record<string, { score: number; at: string }>;
}

const EVALUATED_MARKER = "<!-- sage:evaluated -->";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function buildCommentHtml(score: number, rationale: string, evaluatedAt: string): string {
  return (
    `${EVALUATED_MARKER}` +
    `<p><strong>Sage evaluation</strong> — score <strong>${score}/100</strong></p>` +
    `<p>${escapeHtml(rationale)}</p>` +
    `<p><em>Evaluated at ${evaluatedAt}</em></p>`
  );
}

export class JobQueue {
  private readonly jobs: TraineeJob[] = [];
  private readonly queuedIds = new Set<string>();
  private readonly processed = new Map<string, { score: number; at: string }>();
  private running = 0;
  private readonly stateFile: string;
  private readonly plane: PlaneClient;

  constructor(
    private readonly config: AppConfig,
    private readonly log: Logger,
  ) {
    this.stateFile = config.stateFile;
    this.plane = new PlaneClient(config.plane);
    this.loadState();
  }

  /** Enqueue a job. Returns false when the issue is already queued or processed. */
  enqueue(job: TraineeJob): boolean {
    const id = job.issue.id;
    if (this.queuedIds.has(id) || this.processed.has(id)) {
      this.log.info({ issueId: id }, "duplicate webhook delivery ignored (idempotency)");
      return false;
    }
    this.jobs.push(job);
    this.queuedIds.add(id);
    void this.pump();
    return true;
  }

  private async pump(): Promise<void> {
    while (this.running < this.config.queue.concurrency && this.jobs.length > 0) {
      const job = this.jobs.shift()!;
      this.running++;
      void this.processWithRetry(job).finally(() => {
        this.queuedIds.delete(job.issue.id);
        this.running--;
        void this.pump();
      });
    }
  }

  private async processWithRetry(job: TraineeJob): Promise<void> {
    const { maxAttempts, backoffBaseMs, backoffMaxMs } = this.config.queue;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        await this.process(job);
        return;
      } catch (err) {
        const retryable =
          err instanceof PlaneApiError ? err.retryable : err instanceof Error && err.name === "EvaluationError"
            ? (err as { retryable?: boolean }).retryable !== false
            : true;
        const last = attempt >= maxAttempts || !retryable;
        this.log.error(
          { err, issueId: job.issue.id, attempt, maxAttempts, retryable },
          last ? "trainee job failed permanently" : "trainee job attempt failed; will retry",
        );
        if (last) {
          await sendAlert(
            this.config.alertWebhookUrl,
            `Trainee evaluation FAILED permanently for task ${job.issue.id} (${job.candidate.name || "unknown"}): ${err instanceof Error ? err.message : String(err)}`,
            this.log,
          );
          return;
        }
        const delay = Math.min(backoffBaseMs * 2 ** (attempt - 1), backoffMaxMs);
        await sleep(delay);
      }
    }
  }

  private async process(job: TraineeJob): Promise<void> {
    const { issue, candidate } = job;
    const log = this.log.child({ issueId: issue.id, candidate: candidate.name });
    log.info("processing trainee evaluation job");

    // Idempotency guard #2: if Sage already commented on this task, skip.
    // Covers restarts where local state was lost.
    try {
      const comments = await this.plane.listCommentTexts(issue.project, issue.id);
      if (comments.some((c) => c.includes("Sage evaluation") || c.includes(EVALUATED_MARKER))) {
        log.info("task already carries a Sage evaluation comment; skipping");
        this.markProcessed(issue.id, -1);
        return;
      }
    } catch (err) {
      log.warn({ err }, "could not check existing comments; proceeding anyway");
    }

    const result = await runTraineeEvaluation(
      this.config,
      candidate,
      job.issue.description_html ?? "",
      this.log,
    );

    const evaluatedAt = new Date().toISOString();
    const commentHtml = buildCommentHtml(result.score, result.rationale, evaluatedAt);

    await this.plane.postComment(issue.project, issue.id, commentHtml);
    try {
      await this.plane.patchIssue(issue.project, issue.id, {
        priority: scoreToPriority(result.score),
      });
    } catch (err) {
      // Comment already posted — don't re-run the whole evaluation for a priority failure.
      log.error({ err }, "priority patch failed after comment was posted");
      await sendAlert(
        this.config.alertWebhookUrl,
        `Priority patch failed for task ${issue.id} (${candidate.name}): comment with score ${result.score} WAS posted.`,
        this.log,
      );
    }

    this.markProcessed(issue.id, result.score);
    log.info({ score: result.score }, "trainee evaluation written back to Plan");
  }

  private markProcessed(issueId: string, score: number): void {
    this.processed.set(issueId, { score, at: new Date().toISOString() });
    this.saveState();
  }

  private loadState(): void {
    try {
      const raw = fs.readFileSync(this.stateFile, "utf8");
      const state = JSON.parse(raw) as PersistedState;
      for (const [id, entry] of Object.entries(state.processed ?? {})) {
        this.processed.set(id, entry);
      }
      this.log.info({ count: this.processed.size }, "loaded processed-issue state");
    } catch {
      // No state file yet — fresh start.
    }
  }

  private saveState(): void {
    try {
      fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
      const state: PersistedState = { processed: Object.fromEntries(this.processed) };
      fs.writeFileSync(this.stateFile, JSON.stringify(state, null, 2), "utf8");
    } catch (err) {
      this.log.warn({ err }, "failed to persist processed-issue state");
    }
  }
}
