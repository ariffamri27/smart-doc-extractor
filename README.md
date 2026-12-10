# Smart Document Extractor

Upload any document (photo, scan or PDF). An LLM identifies the document type, extracts the key
fields, tables and full text as structured JSON, and lets you chat with the document.

**Stack:** React (Vite) · Cloudflare Workers · Google Gemini API

## How it works

```
React UI  ──POST /api/extract──▶  Cloudflare Worker  ──▶  Gemini (vision + JSON schema)
          ──POST /api/chat─────▶  (holds API key)     ──▶  Gemini (answers from extracted doc)
```

- `src/` is the React frontend (upload, preview, results tabs, chat)
- `worker/index.js` is the backend API. The Gemini API key only lives here, never in the browser.
- Uploaded files are processed in memory and not stored.

## Run locally

1. Get a free Gemini API key: https://aistudio.google.com/apikey
2. Copy `.dev.vars.example` to `.dev.vars` and paste your key:
   ```
   GEMINI_API_KEY=your-key-here
   ```
3. Install and run:
   ```bash
   npm install
   npm run dev
   ```
4. Open http://localhost:5173

`.dev.vars` is in `.gitignore`, so your key is never pushed to GitHub.

## Deploy to Cloudflare

1. Push this repo to GitHub.
2. Cloudflare dashboard → **Workers & Pages → Create → Import a repository** → pick this repo.
   - Build command: `npm run build`
   - Deploy command: `npx wrangler deploy`
3. After the first deploy: **Settings → Variables and Secrets → Add** →
   type **Secret**, name `GEMINI_API_KEY`, value = your key.
4. **Settings → Domains & Routes** → enable `workers.dev` if it is not enabled.

## Configuration

- Model: change `GEMINI_MODEL` in `wrangler.jsonc` (see https://ai.google.dev/gemini-api/docs/models).
- Limits: max file size and chat limits are at the top of `worker/index.js`.
