# SITED 2027 — Graphify Knowledge Graph & Architecture Map

Generated locally with **Graphify (`graphifyy` 0.9.33)** using local AST extraction (`--code-only`) and offline clustering (`--no-label`) with **0 LLM API calls / 0 tokens**.

## Generated Artifacts (`graphify-out/`)

- [graph.json](graphify-out/graph.json) — Full knowledge graph (**1,314 nodes**, **2,529 edges**, **63 communities** across **91 code files**; 93% `EXTRACTED`, 7% `INFERRED`).
- [GRAPH_REPORT.md](graphify-out/GRAPH_REPORT.md) — Graph summary, god nodes, surprising connections, community breakdown, and knowledge gaps.
- [graph.html](graphify-out/graph.html) — Interactive browser visualization of the knowledge graph.
- [GRAPH_TREE.html](graphify-out/GRAPH_TREE.html) — Collapsible D3 v7 hierarchy tree (`88.7 KB`).
- [CALLFLOW.html](graphify-out/CALLFLOW.html) — Mermaid-based architecture & call-flow diagrams (`17` sections, `16` Mermaid diagrams, `15` call tables).
- [graph.graphml](graphify-out/graph.graphml) — GraphML export for Gephi / yEd.
- [wiki/index.md](graphify-out/wiki/index.md) — Generated local wiki (`73` articles).
- [.graphify_analysis.json](graphify-out/.graphify_analysis.json) & [manifest.json](graphify-out/manifest.json) — Community analysis and incremental extraction manifest.

> Note: `graph.svg` export could not be generated because `matplotlib`'s `_c_internal_utils` DLL is blocked by Windows Application Control in this environment.

## Top Architectural Hubs (`graphify god-nodes`)

1. `ApiClient` (34 edges) — E2E test API client (`test/e2e/helpers/apiClient.js`)
2. `safeWriteJsonSync()` (27 edges) — Atomic JSON persistence helper (`lib/fsSafe.js`)
3. `assertStatus()` (22 edges) — E2E test assertion helper (`test/e2e/helpers/assertions.js`)
4. `httpError()` (21 edges) — HTTP error factory (`lib/validate.js`)
5. `setupIsolatedDataEnv()` (21 edges) & `createTestServer()` (21 edges) — Test harness (`test/e2e/helpers/`)
6. `showToast()` (20 edges) & `setupAdminTabsNav()` (20 edges) — Dashboard UI helpers (`public/dashboard.js`)
7. `KnowledgeBase` (17 edges) — Chatbot/RAG knowledge base (`lib/ai/knowledgeBase.js`)
8. `sendMail()` (16 edges) — Email/SMTP transport (`lib/mailer.js`)

## System Architecture Connections

### 1. Frontend (`public/`)
- **Server-rendered HTML pages** (`server.js` `renderPage()` injecting `public/partials/` + dynamic tokens):
  `index.html`, `guidelines.html`, `dates-fees.html`, `venue.html`, `committee.html`, `contact.html`, `submit.html`, `tracker.html`, `login.html`, `dashboard.html`, `track.html`, `404.html`.
- **Client scripts**:
  - `public/script.js` & `public/motion.js` — Shared site navigation, dynamic content hydration, and UI behavior.
  - `public/submit.js` — Author paper/abstract submission (`POST /api/submissions`, `GET /api/meta`).
  - `public/tracker.js` — Submission status tracking & post-abstract uploads (`POST /api/track`, `POST /api/track/:id/paper`, `POST /api/track/:id/camera-ready`).
  - `public/login.js` — Authentication, registration, and password reset (`POST /api/auth/login`, `/api/auth/register-author`, `/api/auth/forgot-password`, `/api/auth/reset-password`).
  - `public/dashboard.js` — Role-based portal (`author`, `reviewer`, `track_chair`, `admin`) consuming `/api/staff/*`, `/api/auth/*`, `/api/contact/queries*`, and `/api/chatbot/admin/*`.
  - `public/contact.js` — Contact query submission (`POST /api/contact/query`).
  - `public/chatbot.js` — Floating AI assistant widget (`GET /api/chatbot/config`, `POST /api/chatbot/message`).

### 2. Backend & APIs (`server.js`, `routes/`)
- `server.js` mounts Express middleware (CSP/security headers, JSON body parsers, static assets, `.docx` template rendering on `/downloads/:filename`, `/tracks/:slug` SSR, `/admin` redirect, and Google OAuth2 callback on `/`) and routes:
  - `/api` → `routes/submissions.js` (conference metadata, tracks, submissions, tracker uploads) & `routes/contact.js` (public contact form + admin query management/reply)
  - `/api/auth` → `routes/auth.js` (login, registration, logout, `/me`, password change/reset, profile & avatar, notifications)
  - `/api/staff` → `routes/staff.js` (author submissions/feedback, track & committee CRUD, user/reviewer management, abstract screening, reviewer assignment, double-blind PDF & file downloads, review moderation, editorial decisions, fee/camera-ready workflows, track reports & PDFs, conference settings, site content, SMTP config/OAuth)
  - `/api/chatbot` → `routes/chatbot.js` (public config & rate-limited query endpoint)
  - `/api/chatbot/admin` → `routes/chatbotAdmin.js` (provider config/testing, KB document upload/URL/reindexing, conversation logs)

### 3. Authentication & Security (`lib/auth.js`, `lib/users.js`, `lib/mailer.js`)
- **Sessions**: HMAC-SHA256 signed `HttpOnly` cookie (`sited_staff`, legacy `cited_staff`, 8h TTL) verified via `readSession()` and enforced by `requireStaff(...roles)`.
- **Accounts & Passwords**: Env-configured `admin` / `REVIEWERS` merged with `data/users.json` (`lib/users.js`); IP-based brute-force lockout (`isLocked`, `noteFailure`, `clearFailures`).
- **Role Isolation**: `admin`, `track_chair`, `reviewer` (double-blind `reviewerView()` + `generateBlindPdf()`), and `author`.
- **SMTP OAuth2**: Admin initiates Google OAuth2 via `POST /api/staff/smtp/oauth-start`; callback handled in `server.js` via `mailer.handleGoogleOAuthCallback()` and persisted to `data/smtp_oauth.json`.

### 4. Persistence / Data Layer (`data/` & `uploads/`)
The project uses atomic JSON-file storage via `safeWriteJsonSync()` (`lib/fsSafe.js`) rather than an external SQL/NoSQL server:
- `data/submissions.json` ← `lib/store.js`
- `data/users.json` & `data/deleted_default_users.json` ← `lib/users.js`
- `data/tracks.json` ← `lib/tracks.js`
- `data/track_reports.json` ← `lib/trackReports.js`
- `data/committee.json` ← `lib/committee.js`
- `data/conference_settings.json` ← `lib/conferenceSettings.js`
- `data/site_content.json` ← `lib/siteContent.js`
- `data/contact_queries.json` ← `routes/contact.js`
- `data/notifications.json` ← `lib/notifications.js`
- `data/activity_logs.json` ← `lib/activityLogger.js`
- `data/ai_config.json`, `data/knowledge_base.json`, `data/vector_store.json`, `data/chatbot_conversations.json` ← `lib/ai/`
- `data/smtp_config.json` & `data/smtp_oauth.json` ← `lib/mailer.js`
- `uploads/` ← `lib/upload.js` (Multer upload validation & storage)

## Useful Local Query Commands

```powershell
graphify query "<question>" --graph sited-git/sited2027/graphify/graphify-out/graph.json
graphify explain "<node>" --graph sited-git/sited2027/graphify/graphify-out/graph.json
graphify path "<nodeA>" "<nodeB>" --graph sited-git/sited2027/graphify/graphify-out/graph.json
graphify affected "<node>" --graph sited-git/sited2027/graphify/graphify-out/graph.json
```
