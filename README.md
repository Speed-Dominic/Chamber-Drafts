# CHAMBER DRAFT

Private, local-first legal drafting workspace for Indian advocates practicing before the High Court of Madhya Pradesh (Jabalpur, Indore, and Gwalior) and subordinate courts.

## Architecture
- **Frontend**: React 19, Vite, Tailwind CSS, TypeScript (client-side IndexedDB/localStorage chamber vault, DOCX/PDF generators)
- **Backend API**: Express (`server/app.ts`), exposed both via `server.ts` (local dev / standalone Node) and `api/index.ts` (Vercel serverless function)
- **AI Integration**: Server-side `@google/genai` proxy routes (`/api/ai/draft`, `/api/ai/refine-rough`, `/api/template/inspect`, `/api/template/fit-content`) reading `process.env.GEMINI_API_KEY` only on the server

## Local Development

```bash
npm install
cp .env.example .env
# Optional: set GEMINI_API_KEY inside .env for server-side Cloud AI features
npm run dev
```

The app runs on `http://localhost:3000`. All structured petition compilation, rough-draft arrangement, and template cloning exports also work offline without an API key.

## Deploying to Vercel (via GitHub)

1. Push this repository to GitHub (`.gitignore` excludes `.env*`, `node_modules`, `dist`, and `.vercel`).
2. Import the repository in Vercel (`Framework Preset: Vite`, `Build Command: npm run build`, `Output Directory: dist` — preconfigured in `vercel.json`).
3. In Vercel **Project Settings -> Environment Variables**, add `GEMINI_API_KEY` (only if enabling Cloud AI drafting/refinement).
4. Deploy. Static assets serve from `dist/` and all `/api/*` routes execute through `api/index.ts`.
