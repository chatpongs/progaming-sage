import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AppConfig } from "../src/config";
import { extractIssueEvent } from "../src/plane/types";
import { handleTraineeWebhook } from "../src/trainee/webhook";
import { JobQueue } from "../src/trainee/queue";

const SECRET = "test-webhook-secret";
const PROJECT_ID = "4c1b0983-bc7d-4e65-9742-883f23304c7f";

const SAMPLE_PAYLOAD = {
  id: "9fff2827-e538-4a31-9e42-df40a92f722a",
  type_id: null,
  created_at: "2026-07-20T09:24:02.606818Z",
  updated_at: "2026-07-20T09:24:02.606845Z",
  deleted_at: null,
  point: null,
  name: "Trainee - Tawin Moonkongsri",
  description_html:
    "<span><strong>ชื่อ-นามสกุล</strong><br>Tawin Moonkongsri<br><br><strong>อีเมล</strong><br>tothemoon499@gmail.com<br><br></span>",
  description_binary: null,
  priority: "none",
  start_date: null,
  target_date: null,
  sequence_id: 88,
  sort_order: 315535.0,
  completed_at: null,
  archived_at: null,
  is_draft: false,
  external_source: null,
  external_id: null,
  created_by: "3f6a7f26-b439-4d17-bb34-70d906cbefd3",
  updated_by: null,
  project: PROJECT_ID,
  workspace: "52e92641-58d2-4b69-8849-3ab0c21685b9",
  parent: null,
  state: "9c302252-ff2f-4516-8cfb-0e01c42392f9",
  estimate_point: null,
  type: null,
  assignees: ["a7518870-e354-4949-b3eb-3cd3ae2bea99"],
  labels: [],
};

function makeConfig(): AppConfig {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sage-test-"));
  return {
    port: 0,
    logLevel: "silent",
    plane: {
      baseUrl: "https://plan.example",
      workspaceSlug: "progaming",
      webhookSecret: SECRET,
      webhookSecretSha256: createHash("sha256").update(SECRET, "utf8").digest("hex"),
      apiKey: "plane-api-key",
      candidatesProjectId: PROJECT_ID,
      candidatesProjectIdentifier: "CANDI",
    },
    copilot: {
      model: "gpt-5",
      skillsDir: path.join(process.cwd(), "skills"),
      sessionTimeoutMs: 1000,
      allowCliAuth: true,
      providerBaseUrl: "",
      providerApiKey: "",
    },
    queue: { concurrency: 1, maxAttempts: 1, backoffBaseMs: 10, backoffMaxMs: 50 },
    stateFile: path.join(dir, "state.json"),
    nodeEnv: "test",
    alertWebhookUrl: "",
  };
}

describe("webhook handler", () => {
  let config: AppConfig;
  let queue: JobQueue;
  const log = pino({ level: "silent" });

  beforeEach(() => {
    config = makeConfig();
    queue = new JobQueue(config, log);
  });

  // Plane sends the shared secret (or its sha256 hex) in X-Plane-Signature.
  const sign = (_body: unknown) => SECRET;

  it("rejects an invalid signature with 401 and never enqueues", async () => {
    const result = await handleTraineeWebhook(
      { config, queue, log },
      { signature: "deadbeef", body: SAMPLE_PAYLOAD },
    );
    expect(result.status).toBe(401);
  });

  it("rejects a missing signature with 401", async () => {
    const result = await handleTraineeWebhook({ config, queue, log }, { signature: undefined, body: SAMPLE_PAYLOAD });
    expect(result.status).toBe(401);
  });

  it("accepts a valid flat issue payload with 202 and enqueues", async () => {
    const result = await handleTraineeWebhook(
      { config, queue, log },
      { signature: sign(SAMPLE_PAYLOAD), body: SAMPLE_PAYLOAD },
    );
    expect(result.status).toBe(202);
    expect(result.body.accepted).toBe(true);
    expect(result.body.deduplicated).toBe(false);
  });

  it("also accepts the sha256 hex digest of the secret (Plane version variant)", async () => {
    const digest = createHash("sha256").update(SECRET, "utf8").digest("hex");
    const result = await handleTraineeWebhook(
      { config, queue, log },
      { signature: digest, body: { ...SAMPLE_PAYLOAD, id: "another-issue-id" } },
    );
    expect(result.status).toBe(202);
  });

  it("deduplicates a repeated delivery of the same issue", async () => {
    const signature = sign(SAMPLE_PAYLOAD);
    const first = await handleTraineeWebhook({ config, queue, log }, { signature, body: SAMPLE_PAYLOAD });
    const second = await handleTraineeWebhook({ config, queue, log }, { signature, body: SAMPLE_PAYLOAD });
    expect(first.body.deduplicated).toBe(false);
    expect(second.status).toBe(202);
    expect(second.body.deduplicated).toBe(true);
  });

  it("ignores tasks from other projects with 200", async () => {
    const body = { ...SAMPLE_PAYLOAD, project: "00000000-0000-0000-0000-000000000000" };
    const result = await handleTraineeWebhook(
      { config, queue, log },
      { signature: sign(body), body },
    );
    expect(result.status).toBe(200);
    expect(result.body.ignored).toBe("not candidates project");
  });

  it("matches on project_detail.identifier when present", async () => {
    const body = {
      ...SAMPLE_PAYLOAD,
      project: "some-other-uuid",
      project_detail: { identifier: "CANDI" },
    };
    const result = await handleTraineeWebhook(
      { config, queue, log },
      { signature: sign(body), body },
    );
    expect(result.status).toBe(202);
  });

  it("ignores non-issue entities and non-created actions with 200", async () => {
    const updated = { event: "issue", action: "updated", data: SAMPLE_PAYLOAD };
    const r1 = await handleTraineeWebhook(
      { config, queue, log },
      { signature: sign(updated), body: updated },
    );
    expect(r1.status).toBe(200);
    expect(r1.body.ignored).toBe("issue/updated");

    const comment = { event: "issue_comment", action: "created", data: { ...SAMPLE_PAYLOAD, comment_html: "x" } };
    const r2 = await handleTraineeWebhook(
      { config, queue, log },
      { signature: sign(comment), body: comment },
    );
    expect(r2.status).toBe(200);
  });
});

describe("extractIssueEvent", () => {
  it("handles the flat payload shape (issue object at top level)", () => {
    const event = extractIssueEvent(SAMPLE_PAYLOAD);
    expect(event).not.toBeNull();
    expect(event!.entity).toBe("issue");
    expect(event!.issue.id).toBe(SAMPLE_PAYLOAD.id);
  });

  it("handles the wrapped envelope shape", () => {
    const event = extractIssueEvent({ event: "issue", action: "created", data: SAMPLE_PAYLOAD });
    expect(event!.action).toBe("created");
    expect(event!.issue.name).toBe("Trainee - Tawin Moonkongsri");
  });

  it("returns null for unrelated payloads", () => {
    expect(extractIssueEvent({ hello: "world" })).toBeNull();
    expect(extractIssueEvent(null)).toBeNull();
    expect(extractIssueEvent("string")).toBeNull();
  });
});
