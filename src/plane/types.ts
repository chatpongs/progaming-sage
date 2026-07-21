/** Types for the Plane (plane.so) workspace webhook payload and API write-back. */

export interface PlaneIssuePayload {
  id: string;
  name: string;
  description_html: string | null;
  priority?: string | null;
  project: string;
  workspace: string;
  sequence_id?: number;
  project_detail?: { identifier?: string; name?: string } | null;
  [key: string]: unknown;
}

/**
 * Plane workspace webhook envelope. Older/newer self-hosted versions differ:
 * some wrap the entity ({ event, data }) and some post the entity flat.
 * We normalize with `extractIssueEvent`.
 */
export interface PlaneWebhookEnvelope {
  event?: string;
  action?: string;
  webhook_id?: string;
  data?: PlaneIssuePayload;
  [key: string]: unknown;
}

export type PlaneEventAction = "created" | "updated" | "deleted" | "unknown";

export interface NormalizedIssueEvent {
  entity: string; // e.g. "issue"
  action: PlaneEventAction;
  issue: PlaneIssuePayload;
}

function isIssuePayload(value: unknown): value is PlaneIssuePayload {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.id === "string" && typeof v.name === "string" && typeof v.project === "string";
}

/**
 * Normalize the various Plane webhook payload shapes into a single event form.
 * Returns null when the payload does not look like an issue event.
 */
export function extractIssueEvent(body: unknown): NormalizedIssueEvent | null {
  if (typeof body !== "object" || body === null) return null;
  const envelope = body as PlaneWebhookEnvelope;

  // Wrapped form: { event: "issue", action: "created", data: {...issue} }
  if (isIssuePayload(envelope.data)) {
    const entity = typeof envelope.event === "string" ? envelope.event : "issue";
    const action = normalizeAction(envelope.action);
    return { entity, action, issue: envelope.data };
  }

  // Flat form: the issue object itself, possibly with an event hint on top.
  if (isIssuePayload(body)) {
    const action = normalizeAction(envelope.action);
    return { entity: "issue", action, issue: body as unknown as PlaneIssuePayload };
  }

  return null;
}

function normalizeAction(action: unknown): PlaneEventAction {
  if (typeof action === "string") {
    const a = action.toLowerCase();
    if (a === "created" || a === "create") return "created";
    if (a === "updated" || a === "update") return "updated";
    if (a === "deleted" || a === "delete") return "deleted";
    return "unknown";
  }
  // Workspace webhooks configured for issue events only deliver creations —
  // a flat payload with no action hint is treated as created.
  return "created";
}
