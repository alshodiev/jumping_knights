# Jumping Knights website

Marketing site for the Jumping Knights chess academy (New York).

## Layout
- `frontend/` Vite + React 19 + TypeScript + Tailwind 3 + shadcn/ui. Routes (react-router): `/` home, `/videos` feed, `/watch/:id` one video, `/coach` coach sign-in + upload. The home page `src/pages/LandingPage.tsx` composes sections in `src/components/site/` (Header, Hero, Programs, Locations, About, Testimonials, Contact, Footer). All copy (programs, levels, locations, testimonials, FAQ) is in `src/data/content.ts`; links/contact details in `src/config.ts`.
- `backend/` Node + TypeScript (Express) service for the registration chat: Claude greeting -> Telegram forum topic per visitor (long polling, no webhook) -> coach replies relayed to the browser over SSE. See `backend/README.md`. Tests: `cd backend && npm test` (runs against a fake Telegram).
- `.github/workflows/` `ci.yml` (build on PRs), `deploy-frontend.yml` (GitHub Pages on push to main).

## Private videos
- Feed (`/videos`) shows locked grey cards with only the upload date. Each video has its own password set by the coach; the server stores only a scrypt hash. Right password -> short-lived signed link (R2) and the video loads on demand.
- Coach (`/coach`): one account (`COACH_USERNAME` + `COACH_PASSWORD_HASH`), HttpOnly cookie, CSRF header on changes. Uploads go browser -> R2 via a presigned PUT, then `/complete`.
- Backend code: `backend/src/{auth,storage,videos}.ts`; records live in `jk/videos.json` inside the storage (so they survive Render restarts). Dev uses a local folder instead of R2. Tests: `backend/scripts/videos-e2e.ts`.
- Setup steps: `DEPLOY.md` (Private videos). Needs `api.jumpingknights.org` so the cookie is same-site.

## Commands
- `frontend/`: `npm install`, `npm run dev`, `npm run build` (typechecks then builds), `npm run preview`
- `backend/`: `npm install`, `npm run dev`, `npm run typecheck`, `npm test`

## Decisions
- No custom student/coach login. The only sign-in on this site is `/coach` (for the video library). The Login button links to ChessLang at `coaching.jumpingknights.org` (`src/config.ts`). Coaches and students use the same button.
- Contact form posts to the backend (`POST /api/contact`), which relays it to the Telegram group's General area. (The old Google Apps Script is no longer used.) Anti-spam: hidden honeypot field + 5/hour rate limit.
- Footer "Programs" links scroll to the card or open the matching Skill Level accordion item (state lives in `LandingPage`).
- Privacy Policy is a dialog (`PrivacyDialog.tsx`); the text is a plain-language draft that should be reviewed before relying on it.
- Every Register button calls `useRegisterChat().open("<program name>")`; the chat widget (`src/components/chat/RegisterChatWidget.tsx`, bottom-left on desktop, bottom sheet on mobile) starts a session with that topic. Program labels must match `TOPICS` in `backend/src/config.ts`.
- Chat rules: visitor input is disabled until Claude/coach replies; if the coach does not reply within 5 minutes, fall back to collecting contact info.

## Security rules
- Never put API keys or tokens (Anthropic, Telegram) in `frontend/` code. They live only in backend env vars / GitHub Secrets.
- Never commit `.env` files.
- Keep site content as is unless asked; known inconsistencies: private lessons shown as $100/session (Programs) vs $80/hour (FAQ); group $600/12 classes vs "$40/session" (FAQ); Tots "max 4" vs group "4-6".

## Interactive lessons (video + puzzles)
- A lesson is a normal private video plus a JSON spec (`VideoRec.spec`). Coach: `/coach` -> "Add lesson file" on a video. Format: `backend/src/lessonSpec.ts` (zod; answers are checked as legal moves at upload).
- The spec holds the answers, so it is only returned by `/videos/:id/unlock` (right password) and `/coach/videos/:id/play`. The public feed only exposes an `interactive` flag.
- Student player: `frontend/src/components/videos/LessonPlayer.tsx` (chess.js bundled, no CDN, no uploaded code runs). Progress is kept in the browser's localStorage only.
- To import a saved single-file HTML lesson: `node backend/scripts/extract-artifact-lesson.mjs lesson.html out/` -> `out/lesson.mp4` + `out/lesson.json`. Upload the mp4 on /coach, then add the json as its lesson file.

## Public videos
- Coach can press "Make public / Make private" on any video (`VideoRec.public`). Public videos appear in the feed as playable cards for everyone; `GET /videos/:id/watch` returns the signed link (and lesson spec) only when `public` is true, and answers 404 otherwise. Private videos are unchanged: password required, guess limits apply.

## Student names, cloud progress, orientation, page links
- Interactive lessons ask for a name before playing. Progress (solved puzzles + video position) is saved per lesson and per name (case/space-insensitive) in `jk/progress.json` via `PUT/GET /videos/:id/progress`, and also in the browser. Same name = resume; new name = start fresh. Anyone who knows a lesson id and a name can read that child's progress, so store nothing else there. The coach can list and delete students on /coach ("Students").
- The board is always shown from the side to move, read from each puzzle's FEN (Black's turn = from Black's side). Any `orientation` field in a lesson file is accepted but ignored.
- A video can have a `link` (a `/lessons/<slug>/` page on this site). Its feed card and `/watch/:id` then open that page. Standalone lessons live in `frontend/public/lessons/<slug>/` (plain files, served as-is; `vercel.json` redirects the no-slash URL).
- Standalone lesson `punish-opening-mistakes` is the coach's own player (not our LessonPlayer). Credits in its READ ME must stay (rooster sound CC BY; Staunty pieces CC BY-NC-SA).
