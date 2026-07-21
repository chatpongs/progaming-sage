# ProGaming Sage

Internal web service at `https://sage.progaming.cloud`. Sage wraps the GitHub Copilot SDK with
ProGaming-authored custom skills so structured internal workflows can be offloaded to an agent.
One HTTP endpoint per workflow; each endpoint maps 1:1 to a skill in `skills/`.

v1 ships **`POST /trainee`**: when a candidate task is created in the Plan "Candidates" project,
Sage evaluates the candidate (application answers + GitHub + resume) via the
[`trainee-evaluation`](skills/trainee-evaluation/SKILL.md) skill, then writes the result back to
the task as a **comment** (score + rationale) and a **priority** flag.

See [`docs/prd.md`](docs/prd.md) for the full product requirements.

## Architecture

```mermaid
flowchart LR
    A[Google Form] --> B[Apps Script] -->|create task| C[Plan]
    C -->|workspace webhook: issue created| D[Sage /trainee]
    D -->|verify secret + filter CANDI project| E[Job queue]
    E -->|Copilot SDK + trainee-evaluation skill| F[Score 0-100 + rationale]
    F -->|comment + priority| C
```

- `POST /trainee` verifies `X-Plane-Signature`, ignores non-`issue`/non-`created` events and
  non-Candidates projects, parses the Apps Script Q&A block, and returns `202` immediately.
- An in-process queue runs the evaluation with bounded retries (10 s → 20 s, max 3 attempts by
  default) and idempotency on task ID (in-memory set + persisted `data/state.json` + a
  "already commented" check against the Plan API).
- Permanent failures alert via `ALERT_WEBHOOK_URL` and are logged.

## Configuration

Copy `.env.example` to `.env` (locally) or set these in CapRover (production):

| Variable | Required | Purpose |
|---|---|---|
| `PLANE_WEBHOOK_SECRET` | ✅ | Webhook shared secret from Plane (CSV download). Compared against `X-Plane-Signature` |
| `PLANE_API_KEY` | ✅ | Plane API key for write-back (`X-API-Key` header) |
| `PLANE_CANDIDATES_PROJECT_ID` | ✅ | UUID of the Candidates project — the payload carries `project` as a UUID |
| `PLANE_CANDIDATES_PROJECT_IDENTIFIER` | | Project identifier, default `CANDI` (used when the payload includes `project_detail`) |
| `COPILOT_PROVIDER_BASE_URL` | ✅* | OpenAI-compatible endpoint of your LiteLLM proxy, e.g. `https://pilot.progaming.cloud`. When set, sessions run BYOK against it and no GitHub token is needed |
| `COPILOT_PROVIDER_API_KEY` | ✅* | Virtual key for the proxy (required when `COPILOT_PROVIDER_BASE_URL` is set; also `..._FILE`) |
| `COPILOT_MODEL` | ✅* | Model alias on the proxy (e.g. `auto`). Required when a provider is set; defaults to `auto` |
| `GITHUB_TOKEN` | ✅* | Token for the Copilot SDK runtime (or `COPILOT_GITHUB_TOKEN`). *Only when `COPILOT_PROVIDER_BASE_URL` is unset and `ALLOW_CLI_AUTH` is not `true` |
| `PORT` | | Default `3000` |
| `COPILOT_SESSION_TIMEOUT_MS` | | Default `300000` (5 min per evaluation) |
| `QUEUE_CONCURRENCY` / `QUEUE_MAX_ATTEMPTS` | | Defaults `1` / `3` |
| `ALERT_WEBHOOK_URL` | | Chat webhook that receives permanent-failure alerts (`POST {"text": ...}`) |
| `SAGE_STATE_FILE` | | Default `./data/state.json` — persisted idempotency state. Mount a volume for it |

Secrets may also be supplied as files via `PLANE_WEBHOOK_SECRET_FILE` / `PLANE_API_KEY_FILE` / `COPILOT_PROVIDER_API_KEY_FILE`.

## Plan write-back contract

- **Comment**: `POST /api/v1/workspaces/progaming/projects/{project_id}/issues/{issue_id}/comments/`

  ```html
  <!-- sage:evaluated --><p><strong>Sage evaluation</strong> — score <strong>{score}/100</strong></p><p>{rationale}</p><p><em>Evaluated at {ISO8601}</em></p>
  ```

  The hidden `<!-- sage:evaluated -->` marker is used for idempotency re-checks.
- **Priority**: `PATCH /api/v1/workspaces/progaming/projects/{project_id}/issues/{issue_id}/`
  with `{"priority": "<low|medium|high|urgent>"}` mapped from the score:
  `<40 → low`, `40–69 → medium`, `70–84 → high`, `85+ → urgent`.
- Auth: `X-API-Key: $PLANE_API_KEY`.

## Plan webhook setup (one-time, Plane admin)

1. In Plane (`plan.progaming.co.th`): **Workspace Settings → Webhooks → Add webhook**.
2. URL: `https://sage.progaming.cloud/trainee`; enable **`issue` events only**.
3. Plane generates a **secret** — download the CSV immediately and set it as
   `PLANE_WEBHOOK_SECRET` on Sage.
4. Save, then create a test task in the Candidates project; Sage should comment + set priority
   within a couple of minutes.

> Sage filters server-side to the Candidates project (`PLANE_CANDIDATES_PROJECT_ID`), so the
> workspace-level webhook firing for other projects is safe — those events are acknowledged
> with `200` and ignored.

> **Signature check**: Sage accepts the call when `X-Plane-Signature` equals the configured
> secret **or** its SHA-256 hex digest (Plane versions differ in what they send — verify
> against the first real delivery and pin the exact mode in `src/trainee/webhook.ts` if
> needed).

## Development

```bash
npm install
npm run dev        # tsx watch
npm test           # unit tests (parser, signature, filters, idempotency)
npm run typecheck
```

Manual webhook test (send the secret as the signature header, as Plane does):

```bash
# body.json contains a captured Plane webhook payload
curl -X POST http://localhost:3000/trainee \
  -H "content-type: application/json" -H "x-plane-signature: $PLANE_WEBHOOK_SECRET" \
  -d @body.json
```

## Deploy (CapRover)

`captain-definition` points at the Dockerfile (Node 22, production `npm ci`, bundled Copilot
CLI). The healthcheck hits `/healthz`. Remember to:

- set all env vars from `.env.example` in the app config,
- mount a persistent volume at `/app/data` so idempotency state survives redeploys.

## Adding a new endpoint (FR-5)

1. Add `skills/<new-skill>/SKILL.md`.
2. Add a route in `src/app.ts` that verifies the webhook secret, filters, and enqueues a job.
3. The queue / retry / idempotency / alerting plumbing is shared — no changes needed.

## Ownership

Evaluation criteria are owned by the Dev Lead (Nuss) and versioned in
`skills/trainee-evaluation/SKILL.md` — tune via PR.
