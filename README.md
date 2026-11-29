# CHAMBER DRAFT

**A private, local-first legal drafting chamber for Indian advocates** practising before the High Court of Madhya Pradesh (Jabalpur, Indore, Gwalior) and subordinate courts.

Upload one of your own filed pleadings as a **master template**, and Chamber Draft clones its exact formatting, tables, numbering and boilerplate into a new case, replacing only the case-specific matter. Your case data lives in your browser; cloud AI is optional, server-side, and redaction-first.

---

## Contents

- [Highlights](#highlights)
- [How template cloning works](#how-template-cloning-works)
- [Screens](#screens)
- [Tech stack](#tech-stack)
- [Project structure](#project-structure)
- [Getting started](#getting-started)
- [Configuration](#configuration)
- [API reference](#api-reference)
- [Deployment](#deployment)
- [Privacy and security](#privacy-and-security)
- [Quality checklist before filing](#quality-checklist-before-filing)
- [Troubleshooting](#troubleshooting)
- [Roadmap](#roadmap)
- [Disclaimer](#disclaimer)

---

## Highlights

- **Format-exact cloning.** Works on your real `.docx` (and `.odt`) pleadings. The cause title, headings, table geometry, fonts, spacing and numbering styles of the template are preserved.
- **Structured petition compiler.** Parties, chronology, facts, grounds, interim relief, prayer, annexures, affidavit and verification are assembled from one case record.
- **Index, List of Documents and Chronology tables** generated from the matter, with header-aware column mapping.
- **Rough Lab.** Paste rough facts and grounds and arrange them into court-style paragraphs, offline or with AI refinement.
- **Optional Cloud AI.** Gemini is called only from the server, and only if `GEMINI_API_KEY` is set. Matter data can be redacted before it leaves your machine and restored afterwards.
- **Local-first vault.** Matters, templates and settings are stored in IndexedDB in the browser, with an optional passcode lock.
- **Pre-export validation.** Checks template and proceeding compatibility and package integrity before you download.
- **Multiple outputs.** DOCX (primary), PDF, and an in-app HTML preview.
- **Runs anywhere.** Local Node server, Vercel serverless, or a Windows desktop app (Electron, built by GitHub Actions).

---

## How template cloning works

```
  Upload template (.docx/.odt)
            │
            ▼
  1. Inspect   → scan the XML into blocks (paragraphs, table rows)
                 and classify each block's role
            │
            ▼
  2. Plan      → for each block decide: keep / replace / clone_repeat / delete
                 (offline rules, or AI-assisted "selective plan")
            │
            ▼
  3. Patch     → edit the original XML in place, so formatting is untouched
            │
            ▼
  4. Validate  → package integrity + pre-export checks → download
```

Each block gets a **role** and a **lock mode**:

| Category | Examples | Behaviour |
|---|---|---|
| **Constant** | Court headings, section headings, declarations, table headers, `VERSUS`, fixed Index rows (Index, Petition, Vakalatnama) | Kept verbatim |
| **Changeable** | Case number, party lines, deponent, verification, sign-off | Replaced with matter data |
| **Replaceable** | Fact paragraphs, ground paragraphs, prayer, chronology rows, annexure rows | First block is the prototype; it is cloned once per item and surplus blocks are removed |

You can inspect and override every block's role and lock mode in the **Word Format Studio**.

---

## Screens

| Screen | Purpose |
|---|---|
| **Chamber Dashboard** | Active matters, status and quick actions |
| **Drafting Studio** | Case record, parties, chronology, facts, grounds, prayer, annexures, template cloning and export |
| **Proceeding Library** | Catalogue of proceeding types (writ, bail, civil, etc.) and their structure |
| **Master Template Library** | Upload, inspect, approve and manage templates; Word Format Studio |
| **Document Centre** | Generated drafts and exports |
| **Legal Knowledge Base** | Reference material for drafting |
| **Vault & Security** | Passcode lock, redaction settings, backup |

---

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | React 19, TypeScript, Vite, Tailwind CSS 4, Motion, Lucide |
| Storage | IndexedDB / localStorage (client-side vault) |
| Documents | `docx`, `jszip`, `mammoth`, `pdf-lib`, `jspdf` |
| Backend | Express (`server/app.ts`) |
| AI | `@google/genai`, server-side only |
| Hosting | Local Node, Vercel (`api/index.ts`), Electron (Windows) |

---

## Project structure

```
.
├── api/index.ts                  # Vercel serverless entry (wraps createApiApp)
├── server.ts                     # Local / standalone Node entry (Vite middleware in dev)
├── server/
│   ├── app.ts                    # Express app: AI proxy and template routes
│   └── templateCloner.ts         # Template scanner, classifier, cloner, format editor
├── src/
│   ├── main.tsx, App.tsx
│   ├── components/               # Dashboard, DraftingStudio, WordFormatStudio, RoughLabView, ...
│   ├── services/
│   │   ├── courtCompiler.ts      # Structured petition compilation
│   │   ├── templateCloneClient.ts# Clone plan builder (offline and AI-selective)
│   │   ├── documentEngine.ts     # DOCX / PDF generation
│   │   ├── localVault.ts         # IndexedDB vault
│   │   ├── redaction.ts          # Redact / restore for cloud AI
│   │   └── preExportValidator.ts # Compatibility and integrity checks
│   ├── data/seedData.ts
│   └── types/legal.ts            # Domain types (CaseMatter, MasterTemplate, ...)
├── .github/workflows/build-windows.yml
├── vercel.json
├── vite.config.ts
└── .env.example
```

---

## Getting started

### Prerequisites

- Node.js 22+
- npm (or Bun; a `bun.lock` is included)

### Run locally

```bash
npm install
cp .env.example .env        # optional: add GEMINI_API_KEY for Cloud AI features
npm run dev
```

Open <http://localhost:3000>.

Everything that does not need AI works **without an API key**: structured compilation, rough-draft arrangement, template inspection, cloning and export.

### Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Start Express + Vite middleware (hot reload) |
| `npm run build` | Production frontend build into `dist/` |
| `npm run preview` | Preview the built frontend |
| `npm run lint` | Type-check with `tsc --noEmit` |
| `npm run clean` | Remove `dist` and `server.js` |

> `npm start` runs `node server.ts`. Plain Node cannot execute TypeScript on every version, so for production use `tsx server.ts` (with `NODE_ENV=production`) or bundle the server first.

---

## Configuration

| Variable | Required | Description |
|---|---|---|
| `GEMINI_API_KEY` | No | Server-side key for Cloud AI drafting, refinement and AI-selective cloning. Never exposed to the browser. |
| `APP_URL` | No | Public URL of the deployment |
| `PORT` | No | Server port (default `3000`) |
| `NODE_ENV` | No | `production` serves `dist/` statically |

Without `GEMINI_API_KEY`, AI routes return `503` and the UI falls back to the offline path.

---

## API reference

All routes are served by `server/app.ts`.

| Method | Route | Purpose |
|---|---|---|
| `GET` | `/api/health` | Health check |
| `POST` | `/api/ai/draft` | AI-assisted drafting of facts and grounds |
| `POST` | `/api/ai/refine-rough` | Refine rough facts and grounds into court style |
| `POST` | `/api/ai/brief` | Generate a Brief of the Case |
| `POST` | `/api/template/inspect` | Scan a template and return its blueprint (blocks, roles, formatting) |
| `POST` | `/api/template/fit-content` | AI-fit matter content to template slots |
| `POST` | `/api/template/ai-selective-plan` | AI decides keep / replace / clone_repeat / delete per block |
| `POST` | `/api/template/clone-export` | Apply a clone plan to the template and return the new file |
| `POST` | `/api/template/apply-format-edits` | Apply Word Format Studio edits to a template |

---

## Deployment

### Vercel (via GitHub)

1. Push the repository to GitHub. `.gitignore` excludes `.env*`, `node_modules`, `dist` and `.vercel`.
2. Import it in Vercel. `vercel.json` already sets the Vite framework, `npm run build`, and `dist` as the output directory.
3. Add `GEMINI_API_KEY` under **Project Settings → Environment Variables** (only if you want Cloud AI).
4. Deploy. Static files are served from `dist/`; all `/api/*` requests go through `api/index.ts`.

### Windows desktop app

`.github/workflows/build-windows.yml` builds the frontend, bundles `server.ts` into a single file, wraps it in Electron and publishes a Windows installer. Trigger it manually (**Actions → Build Windows EXE → Run workflow**) or push a `v*` tag.

---

## Privacy and security

- **Local-first.** Matters, templates and settings stay in your browser's IndexedDB.
- **Server-side AI only.** The API key never reaches the client.
- **Redact before cloud.** When enabled, names, case numbers and crime or police-station details are replaced by tokens before any AI call, and restored in the response.
- **Manual confirmation.** You can require explicit confirmation before any cloud call.
- **Passcode lock.** Optional vault lock in Vault & Security.
- **Back up regularly.** Browser storage can be cleared by the browser or by you. Use the vault backup option.

Advocates are bound by client confidentiality. Review your redaction settings before enabling Cloud AI on privileged matters.

---

## Quality checklist before filing

Generated drafts are a starting point. Always check:

- [ ] **No stale data** from the template (old party names, addresses, order dates, case numbers, deponent)
- [ ] **No placeholders** left: `[DATE]`, `[PARTICULARS]`, `No Annexures Listed`, `xyz`
- [ ] **Cause title** correct on every page, including the Index, List of Documents, Chronology and Affidavit pages
- [ ] **Index and List of Documents**: annexure labels (P/1, P/2...), dates, copy/original and page numbers in the right columns; no double serial numbers when opened in Word
- [ ] **Annexure references** in facts and grounds match the annexure list
- [ ] **Affidavit**: correct deponent, verification place and date
- [ ] **Template matches the proceeding** (do not clone a writ template into a bail application)
- [ ] **Sign-off** carries the advocate's name, place and date
- [ ] Statutory references (IPC/CrPC vs BNS/BNSS) are right for the date of the offence and the forum

---

## Troubleshooting

| Problem | Likely cause and fix |
|---|---|
| `Cloud AI key is not configured` (503) | Set `GEMINI_API_KEY` in `.env` or in the Vercel environment, then restart |
| `npm start` fails on `server.ts` | Plain Node cannot run TypeScript; use `tsx server.ts` |
| Vite cannot find its config | File must be named `vite.config.ts` (not `vite_config.ts`) |
| Table rows or fixed Index rows go missing after an AI clone | Re-run the clone with AI off and compare; the offline plan is deterministic |
| Output shows another client's details | The template had them in a locked block; mark the block as changeable in Word Format Studio |
| Data disappeared | Browser storage was cleared; restore from a vault backup |

---

## Roadmap

- Auto-extract annexure labels and chronology dates from facts
- Post-clone leak scanner for template-origin data
- Guard rails on AI clone plans (structure-preserving validation)
- Bail and criminal templates for Madhya Pradesh practice
- Hindi drafting support with Devanagari typography

---

## Disclaimer

Chamber Draft is a drafting aid, not legal advice. Outputs must be reviewed and settled by a qualified advocate before filing. Verify all citations, statutory provisions and procedural requirements against current law and the rules of the relevant court.
