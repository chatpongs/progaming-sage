import type { AppConfig } from "../config";

const VALID_PRIORITIES = new Set(["none", "urgent", "high", "medium", "low"]);

export type Priority = "urgent" | "high" | "medium" | "low";

export class PlaneApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "PlaneApiError";
  }
}

export class PlaneClient {
  constructor(private readonly config: AppConfig["plane"]) {}

  private async request(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: unknown }> {
    const url = `${this.config.baseUrl}${path}`;
    const res = await fetch(url, {
      method,
      headers: {
        "content-type": "application/json",
        "x-api-key": this.config.apiKey,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      // non-JSON response body; keep as text
    }
    if (!res.ok) {
      const retryable = res.status === 429 || res.status >= 500;
      throw new PlaneApiError(
        `Plan API ${method} ${path} failed: HTTP ${res.status} — ${text.slice(0, 500)}`,
        res.status,
        retryable,
      );
    }
    return { status: res.status, body: parsed };
  }

  async getIssue(projectId: string, issueId: string): Promise<Record<string, unknown>> {
    const { body } = await this.request(
      "GET",
      `/api/v1/workspaces/${this.config.workspaceSlug}/projects/${projectId}/issues/${issueId}/`,
    );
    return (body ?? {}) as Record<string, unknown>;
  }

  async postComment(projectId: string, issueId: string, commentHtml: string): Promise<void> {
    await this.request(
      "POST",
      `/api/v1/workspaces/${this.config.workspaceSlug}/projects/${projectId}/issues/${issueId}/comments/`,
      { comment_html: commentHtml },
    );
  }

  async patchIssue(
    projectId: string,
    issueId: string,
    patch: { priority: Priority },
  ): Promise<void> {
    if (!VALID_PRIORITIES.has(patch.priority)) {
      throw new Error(`invalid priority: ${patch.priority}`);
    }
    await this.request(
      "PATCH",
      `/api/v1/workspaces/${this.config.workspaceSlug}/projects/${projectId}/issues/${issueId}/`,
      { priority: patch.priority },
    );
  }

  /** Fetch the issue's comment thread. Returns [] when the endpoint shape differs. */
  async listCommentTexts(projectId: string, issueId: string): Promise<string[]> {
    const { body } = await this.request(
      "GET",
      `/api/v1/workspaces/${this.config.workspaceSlug}/projects/${projectId}/issues/${issueId}/comments/`,
    );
    const results = extractResults(body);
    return results
      .map((c) => (typeof c.comment_html === "string" ? c.comment_html : ""))
      .filter((s) => s.length > 0);
  }
}

function extractResults(body: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(body)) return body as Array<Record<string, unknown>>;
  if (typeof body === "object" && body !== null) {
    const grouped = (body as Record<string, unknown>).grouped_results;
    if (Array.isArray(grouped)) return grouped as Array<Record<string, unknown>>;
    const results = (body as Record<string, unknown>).results;
    if (Array.isArray(results)) return results as Array<Record<string, unknown>>;
  }
  return [];
}
