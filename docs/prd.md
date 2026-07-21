---
category: proposal
stage: 🟢 active
project: progaming-sage
platform:
  - Self-Hosted
tools:
  - Express
  - TypeScript
  - GitHub Copilot SDK
  - Plan (plan.progaming.co.th)
---

# ProGaming Sage — Product Requirements Document (PRD)

## 1. Document Purpose

This PRD defines the product requirements for **ProGaming Sage**, an internal web service hosted at [https://sage.progaming.cloud](https://sage.progaming.cloud). It covers the product vision, business objectives, personas, the v1 endpoint scope, functional and non-functional requirements, integration contracts, and rollout phasing.

Intended audience: ProGaming leadership, the engineer(s) building Sage, hiring managers who will consume its output, and the Dev Lead (Nuss) who owns the roadmap.

---

## 2. Product Vision

ProGaming Sage is a small, opinionated TypeScript web service that wraps the **GitHub Copilot SDK** with ProGaming-authored **custom skills** so that structured internal workflows can be offloaded to an agent with the right context and tools — without each team having to build their own agent plumbing.

The service exposes one HTTP endpoint per workflow. Each endpoint maps to exactly one custom skill. The first endpoint is **`/trainee`**, which evaluates new trainee candidates the moment their application lands in our task tracker and writes a score and rationale back onto the candidate's task — so managers spend their time on the promising few, not on triaging the many.

Sage is not a general-purpose chatbot, not a replacement for our task tracker, and not a decision-maker. It is an assistant that prepares decisions for humans to confirm.

---

## 3. Business Objectives

| # | Objective | Success Measure |
|---|-----------|-----------------|
| 1 | Reduce manager time spent on first-pass trainee screening | Average minutes per candidate review drops meaningfully within the first hiring cycle |
| 2 | Filter out low-fit candidates effortlessly | Low-score candidates are visibly flagged on their task without manager effort |
| 3 | Surface high-fit candidates sooner | High-score candidates are identifiable on the board at a glance, enabling same-week interview invitations |
| 4 | Keep evaluations consistent across managers and positions | One shared evaluation criteria applied by the skill, versioned in code |
| 5 | Establish Sage as a reusable internal pattern | A second endpoint is added using the same skeleton without re-architecting |

---

## 4. Target Users

### 4.1 Primary Users

| User | Primary Activities |
|------|--------------------|
| Hiring Manager (per position) | Reviews candidate tasks in Plan, sees the Sage-produced score and rationale, decides invite / reject |
| Dev Lead (Nuss) | Owns the evaluation criteria, tunes the skill, reviews Sage's hit rate |

### 4.2 Secondary Users

| User | Activities |
|------|------------|
| HR / People Ops | Observes outcomes, reports on funnel metrics |
| Future Sage endpoint consumers | Other teams proposing new skills/endpoints (e.g., CV parsing for non-trainee roles, interview scheduling prep) |

### 4.3 Explicit Non-Users

- **Candidates** never interact with Sage directly. They continue to apply via the existing Google Form.
- **Sage does not auto-reject.** All final decisions remain with the hiring manager.

---

## 5. Current Workflow (As-Is)

1. Candidate fills the public **Google Form** for a traineeship position.
2. A **Google Apps Script** bound to the form converts the submission fields into an HTML description (each question title bolded, followed by the answer) and POSTs it to Plan's API at `plan.progaming.co.th` to create a task named `Trainee - <Name>` in the intake project, assigned to the responsible hiring manager. (The same script also emails a copy of the submission.)
3. The manager manually reads the task, clicks through the GitHub profile and resume links inside the description, forms an opinion, and decides whether to invite the candidate for an interview.

**Pain points:**
- Each evaluation takes meaningful focused time.
- Quality of evaluation varies between managers and between days.
- Low-fit candidates consume the same triage effort as high-fit ones.
- Strong candidates sometimes wait days for a first look.

---

## 6. Proposed Workflow (To-Be)

The Google Apps Script flow is **unchanged** — it still only creates the task in Plan. The new trigger is a **Plan webhook** (Plane.so webhooks) that fires whenever a task is created. Plane webhooks are configured at the workspace level and carry the originating project in the payload, so Sage receives every task-created event and **filters server-side for the "Candidates" project (identifier `CANDI`)**. Because the webhook originates from Plan itself, its payload carries the new task's ID — Sage therefore knows exactly which task to update. Plan remains the source of truth; Sage is an enrichment service.

```mermaid
flowchart LR
    A[Candidate submits Google Form] --> B[Google Apps Script]
    B -->|POST create task| C[Plan<br/>plan.progaming.co.th]
    C -->|webhook: task created| D[ProGaming Sage<br/>sage.progaming.cloud/trainee]
    D -->|filter: project == CANDI| D
    D -->|invoke| E[Copilot SDK<br/>+ trainee-evaluation skill]
    E -->|score + rationale| D
    D -->|POST comment + PATCH priority| C
    C --> F[Hiring Manager reviews enriched task]
```

**Sequence:**

1. Plan fires its **task-created webhook** to `https://sage.progaming.cloud/trainee`. The payload contains the full task object, including `id`, `name` (`Trainee - <Name>`), `description_html` (the Q&A block written by the Apps Script), and `project` / `project_detail.identifier`.
2. Sage's `/trainee` endpoint verifies the `X-Plane-Signature` header against the webhook secret, ignores any event that is not a task creation, and ignores any task whose project identifier is not `CANDI`.
3. For a matching task, Sage parses the `description_html` to extract the candidate's answers — name, email, GitHub URL, resume URL, position applied for, and any other form fields — using the known Google Form question titles as anchors.
4. Sage invokes the **`trainee-evaluation` custom skill** via the Copilot SDK with the extracted fields.
5. The skill retrieves the candidate's materials (GitHub profile/repo activity, and the resume by fetching `resumeUrl` and parsing the document), applies the ProGaming trainee evaluation criteria, and produces:
   - a **numeric score (0–100)**, and
   - a **short rationale** explaining the score (strengths, gaps, red flags).
6. Sage writes the result back to the same task in Plan:
   - a **comment** containing the score, the rationale, and the evaluation timestamp, and
   - a **priority** set from the score band (`urgent` / `high` / `medium` / `low`) so the board is sortable at a glance.
7. The hiring manager opens the Candidates board and sees, per candidate: name, priority flag, and a Sage comment with the score and rationale. They spend their time only on the candidates that merit it.

---

## 7. Functional Requirements

### 7.1 Service-Level

| ID | Requirement | Priority |
|----|-------------|----------|
| FR-1 | The service is an **Express app in TypeScript**, deployable as a single Node process (Docker-friendly) | Must |
| FR-2 | The service exposes one HTTP POST endpoint per workflow; v1 ships with **`/trainee`** only | Must |
| FR-3 | Each endpoint maps 1:1 to a named **Copilot SDK custom skill** stored in the repo | Must |
| FR-4 | Skill definitions live in version control alongside the app and are loaded at startup | Must |
| FR-5 | Adding a new endpoint must not require changes to shared plumbing beyond registering the route and skill | Must |
| FR-6 | The service exposes `GET /healthz` for uptime checks | Must |

### 7.2 `POST /trainee`

| ID | Requirement | Priority |
|----|-------------|----------|
| FR-10 | Accepts Plane's task-created webhook payload. Sage verifies `X-Plane-Signature` using the webhook secret before any processing | Must |
| FR-11 | Processes **only `issue` / task-created events**; updates, deletes, and all other event types are acknowledged with `200` and ignored, so Sage's own write-back can never re-trigger an evaluation loop | Must |
| FR-11A | Evaluates only tasks whose `project_detail.identifier` is `CANDI`; tasks from any other project are acknowledged and ignored | Must |
| FR-11B | Parses `description_html` using the known Google Form question titles to extract: candidate name, email, GitHub URL, resume URL, and position. Malformed or missing fields are reported in the rationale instead of failing silently | Must |
| FR-12 | On valid extraction, invokes the `trainee-evaluation` skill via the Copilot SDK | Must |
| FR-13 | The skill fetches and reads the candidate's public GitHub profile and fetches + parses the resume document at `resumeUrl` as part of its evaluation | Must |
| FR-14 | The skill returns a structured result: `{ score: number (0–100), rationale: string }` using the criteria defined in the skill | Must |
| FR-15 | On successful evaluation, Sage **posts a comment** to the task (`POST /api/v1/workspaces/progaming/projects/{project_id}/issues/{issue_id}/comments/`) containing the score, rationale, and timestamp, and **patches the task priority** (`PATCH /api/v1/workspaces/progaming/projects/{project_id}/issues/{issue_id}/`) according to the score band | Must |
| FR-16 | Returns `202 Accepted` to the webhook caller once the payload is verified and the work is queued; the evaluation and Plan update happen asynchronously | Should |
| FR-17 | On Copilot SDK failure or Plan API failure, retries with bounded backoff and eventually surfaces a permanent failure (alert + log) | Must |
| FR-18 | Never silently swallows a failure — every failure path leaves an observable trace | Must |

### 7.3 `trainee-evaluation` Custom Skill

| ID | Requirement | Priority |
|----|-------------|----------|
| FR-20 | Encodes the ProGaming trainee evaluation criteria (technical signal from GitHub, resume quality, position fit) as explicit instructions to the agent | Must |
| FR-21 | Produces scores on the **0–100 scale** with banding: `<40` → priority `low`, `40–69` → priority `medium`, `70–84` → priority `high`, `85+` → priority `urgent` | Must |
| FR-22 | Rationale is written for a hiring manager audience: 2–6 sentences, specific, no filler | Must |
| FR-23 | The criteria are versioned in git alongside the skill; changes are reviewable in PRs | Must |
| FR-24 | The skill does not invent facts about the candidate; if GitHub or the resume URL is unreachable or unparsable, the skill reports that explicitly in the rationale and scores conservatively | Must |

### 7.4 Plan Integration Contract

- **Inbound (webhook):** Plane workspace-level webhook, `issue` events only, URL `https://sage.progaming.cloud/trainee`. Secret generated by Plane at webhook creation (downloaded as CSV) and stored as `PLANE_WEBHOOK_SECRET` in Sage's environment.
- **Outbound (write-back):**
  - Comment: `POST /api/v1/workspaces/progaming/projects/{project_id}/issues/{issue_id}/comments/` with body `{ "comment_html": "<p><strong>Sage evaluation</strong> — score <strong>{score}/100</strong></p><p>{rationale}</p><p><em>Evaluated at {ISO8601}</em></p>" }`.
  - Priority: `PATCH /api/v1/workspaces/progaming/projects/{project_id}/issues/{issue_id}/` with body `{ "priority": "<low|medium|high|urgent>" }`.
- **Auth (outbound):** `X-API-Key` header using a dedicated Plan API key for Sage, stored as `PLANE_API_KEY` in Sage's environment.

The exact comment HTML template and priority mapping are documented in the repo's README and versioned with the service.

---

## 8. Non-Functional Requirements

| ID | Requirement |
|----|-------------|
| NFR-1 | **Latency**: end-to-end from webhook receipt to Plan update should typically complete in under a couple of minutes; caller gets `202` immediately |
| NFR-2 | **Reliability**: a failed evaluation must be retryable; the service must not lose a candidate silently. Plane retries failed webhook deliveries with exponential backoff (~10 min, ~30 min, …), and Sage must tolerate receiving the same event more than once (idempotency on task ID) |
| NFR-3 | **Observability**: structured logs per request with task ID and candidate email; failures alert the Dev Lead |
| NFR-4 | **Security**: `/trainee` accepts only Plane webhook calls with a valid `X-Plane-Signature`; service is not publicly browseable |
| NFR-5 | **Secrets**: Copilot/GitHub credentials, `PLANE_API_KEY`, and `PLANE_WEBHOOK_SECRET` live in environment variables, never in the repo |
| NFR-6 | **Deploy**: Docker container, deployable on existing ProGaming infra alongside Plan |
| NFR-7 | **Privacy**: candidate PII (name, email, resume) is processed transiently and not persisted by Sage beyond logs with short retention |
| NFR-8 | **Cost-awareness**: skill is written to minimize unnecessary Copilot SDK turns (single-pass evaluation, no idle chit-chat) |

---

## 9. Scope

### 9.1 In Scope (v1)

- Express + TypeScript service skeleton
- `POST /trainee` endpoint with Plane webhook signature verification
- `trainee-evaluation` Copilot custom skill with the v1 evaluation criteria
- Plan write-back integration (comment + priority)
- Plan webhook configuration (workspace-level, `issue` events → Sage) with setup instructions in the project README
- `GET /healthz`
- Docker packaging + deploy to `sage.progaming.cloud`
- Structured logging and failure alerts

### 9.2 Out of Scope (v1)

- Any UI for Sage (results are viewed in Plan, not in Sage)
- Auto-rejecting or auto-inviting candidates
- Evaluating non-trainee applicants
- Storing candidate data in a Sage-side database
- Interview scheduling
- Additional Sage endpoints (each is its own future PRD)
- Modifying the Google Apps Script (it stays as-is)

---

## 10. Resolved Decisions

1. **Plan API shape** — resolved. `PATCH /api/v1/workspaces/{workspace_slug}/projects/{project_id}/issues/{issue_id}/` updates the task (priority); comments are posted to the issue comments endpoint. Our workspace slug is `progaming`.
2. **Score scale** — resolved. **0–100**, banded to Plan priorities: `<40` low, `40–69` medium, `70–84` high, `85+` urgent.
3. **Webhook scope** — resolved. Plane webhooks are workspace-level; Sage subscribes to `issue` events and filters server-side to the **"Candidates" project (identifier `CANDI`)**. Webhook creation steps go in the project README.
4. **Criteria ownership** — resolved. The Dev Lead (Nuss) owns the v1 evaluation criteria; tuning after the first real candidates is expected and happens via PR.
5. **Auth mechanism** — resolved. Webhook shared secret (`X-Plane-Signature`) for inbound; `X-API-Key` for outbound Plan API calls.
6. **Resume format** — resolved. The candidate supplies a link in the Google Form; the agent fetches and parses the document itself. v1 commits to **PDF and publicly-viewable Google Drive links**; anything else is flagged in the rationale and scored conservatively.
7. **Candidate field mapping** — resolved. Fields live in the task's `description_html` as `<strong>{question title}</strong><br/>{answer}` pairs produced by the Apps Script; Sage parses by matching known Google Form question titles.

---

## 11. Phasing

| Phase | Content | Exit Criteria |
|-------|---------|---------------|
| **P0 — Skeleton** | Express+TS app, `/healthz`, skill-loading plumbing, deploy to sage.progaming.cloud | Health endpoint live on the real domain |
| **P1 — /trainee happy path** | Endpoint + v1 skill + Plan write-back, manually triggered curl tests with a captured real webhook payload | A test candidate flows form → Plan → Sage → Plan update end-to-end in staging |
| **P2 — Webhook wiring** | Workspace webhook for `issue` events points at production Sage; README documents the setup | Real candidate submissions enriched automatically |
| **P3 — Hardening** | Retries, idempotency, alerting, log review, criteria v1.1 based on first real candidates | One full hiring cycle run with Sage active |

---

## 12. Success Review

After the first full hiring cycle with Sage active, the Dev Lead reviews:

- Manager-reported time saved per candidate
- Distribution of Sage scores vs. final human decisions (hit rate on both ends)
- Criteria gaps discovered
- Whether the pattern is worth extending to a second endpoint
