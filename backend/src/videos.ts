import crypto from "node:crypto";
import { Router, type NextFunction, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { config } from "./config.js";
import {
  endCoachSession, fakeVerify, hashPassword, isCoach, requireCoach, startCoachSession, verifyPassword,
} from "./auth.js";
import { getStorage, type Storage } from "./storage.js";
import { lessonSpecSchema, type LessonSpec } from "./lessonSpec.js";

// ---------------------------------------------------------------------------
// Records: one small JSON file kept next to the videos (so it survives Render restarts).
// ---------------------------------------------------------------------------

interface VideoRec {
  id: string;
  note: string;          // private, only the coach sees it
  title?: string;        // shown to everyone on the video card (optional)
  createdAt: number;
  size: number;
  key: string;
  status: "uploading" | "ready";
  pw: string;            // scrypt hash of this video's password (never leaves the server)
  link?: string;         // a page on this site that opens instead of the player, e.g. /lessons/punish-opening-mistakes/
  public?: boolean;      // true = shown to everyone in the feed with no password
  spec?: LessonSpec;     // present = interactive lesson (puzzles that pause the video)
}
interface Db { videos: VideoRec[] }

// ---- student progress for interactive lessons (kept in its own file) ----
interface ProgRec { name: string; solved: number[]; position: number; updatedAt: number }
interface ProgDb { lessons: Record<string, Record<string, ProgRec>> }
const PROG_KEY = "jk/progress.json";
const MAX_STUDENTS_PER_LESSON = 300;
let pdb: ProgDb | null = null;
let pchain: Promise<unknown> = Promise.resolve();
async function loadP(st: Storage): Promise<ProgDb> {
  if (pdb) return pdb;
  const text = await st.getText(PROG_KEY);
  pdb = text ? (JSON.parse(text) as ProgDb) : { lessons: {} };
  return pdb;
}
function mutateP<T>(st: Storage, fn: (d: ProgDb) => T): Promise<T> {
  const run = pchain.then(async () => {
    const draft = structuredClone(await loadP(st));
    const result = fn(draft);
    await st.putText(PROG_KEY, JSON.stringify(draft));
    pdb = draft;
    return result;
  });
  pchain = run.catch(() => undefined);
  return run;
}
/** "  Sam   Lee " -> "sam lee": the same child typing their name again gets the same record. */
const nameKey = (raw: string) => raw.replace(/[\u0000-\u001f\u007f]/g, "").trim().replace(/\s+/g, " ").toLowerCase().slice(0, 40);
const nameSchema = z.string().max(80).transform((s) => s.replace(/[\u0000-\u001f\u007f]/g, "").trim().replace(/\s+/g, " ")).refine((s) => s.length >= 1 && s.length <= 40, "Enter a name (1 to 40 characters).");

const DB_KEY = "jk/videos.json";
let db: Db | null = null;
let chain: Promise<unknown> = Promise.resolve();

async function load(st: Storage): Promise<Db> {
  if (db) return db;
  const text = await st.getText(DB_KEY);
  db = text ? (JSON.parse(text) as Db) : { videos: [] };
  return db;
}

/** One change at a time; the file is saved before the change counts. */
function mutate<T>(st: Storage, fn: (d: Db) => T): Promise<T> {
  const run = chain.then(async () => {
    const draft = structuredClone(await load(st));
    const result = fn(draft);
    await st.putText(DB_KEY, JSON.stringify(draft));
    db = draft;
    return result;
  });
  chain = run.catch(() => undefined);
  return run;
}

/** For tests: forget the in-memory copy. */
export function resetVideoCache() { db = null; pdb = null; }

const newId = () => crypto.randomBytes(9).toString("base64url");
const keyFor = (id: string) => `videos/${id}.mp4`;

// ---------------------------------------------------------------------------
// Guessing protection for video passwords (in memory; resets on restart)
// ---------------------------------------------------------------------------

interface Bucket { count: number; resetAt: number }
const perIpVideo = new Map<string, Bucket>();
const perVideo = new Map<string, Bucket>();
const IP_MAX = 5, IP_WINDOW = 10 * 60_000;
const VIDEO_MAX = 12, VIDEO_WINDOW = 15 * 60_000;

function blocked(map: Map<string, Bucket>, key: string, max: number): boolean {
  const b = map.get(key);
  if (!b) return false;
  if (b.resetAt <= Date.now()) { map.delete(key); return false; }
  return b.count >= max;
}
function addFail(map: Map<string, Bucket>, key: string, window: number) {
  const now = Date.now();
  const b = map.get(key);
  if (!b || b.resetAt <= now) map.set(key, { count: 1, resetAt: now + window });
  else b.count += 1;
}
setInterval(() => {
  const now = Date.now();
  for (const m of [perIpVideo, perVideo]) {
    for (const [k, b] of m) if (b.resetAt <= now) m.delete(k);
    if (m.size > 20000) m.clear(); // safety valve against memory growth
  }
}, 5 * 60_000).unref();

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

const wrap = (fn: (req: Request, res: Response) => Promise<unknown> | unknown) =>
  (req: Request, res: Response, next: NextFunction) => Promise.resolve(fn(req, res)).catch(next);

const idOf = (req: Request) => String(req.params.id);
const passwordSchema = z.string().min(8, "Use at least 8 characters.").max(100);

const loginLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 8, skipSuccessfulRequests: true, standardHeaders: true, legacyHeaders: false, message: { error: "Too many sign-in attempts. Try again later." } });
const unlockLimiter = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false, message: { error: "Too many tries. Please wait a minute." } });
const publicLimiter = rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false });

let globalLoginFails: Bucket = { count: 0, resetAt: 0 };

export function videoRouter(): Router {
  const r = Router();

  // Nothing here should ever be cached by a browser or CDN (it can contain watch links)
  r.use((_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); });

  const storageOr503 = (res: Response): Storage | null => {
    const st = getStorage();
    if (!st) res.status(503).json({ error: "Videos are not set up yet." });
    return st;
  };

  // ---- coach sign-in ----
  r.post("/coach/login", loginLimiter, wrap(async (req, res) => {
    if (!config.coachPasswordHash) return void res.status(503).json({ error: "Coach sign-in is not set up yet." });
    const body = z.object({ username: z.string().max(100), password: z.string().max(200) }).safeParse(req.body);
    if (!body.success) return void res.status(400).json({ error: "Enter your username and password." });
    const now = Date.now();
    if (globalLoginFails.resetAt > now && globalLoginFails.count >= 40) return void res.status(429).json({ error: "Too many sign-in attempts. Try again later." });
    // Always run the full password check so a wrong username takes as long as a wrong password
    const passOk = await verifyPassword(body.data.password, config.coachPasswordHash);
    const userOk = body.data.username.trim().toLowerCase() === config.coachUsername.toLowerCase();
    if (!passOk || !userOk) {
      if (globalLoginFails.resetAt <= now) globalLoginFails = { count: 0, resetAt: now + 3600_000 };
      globalLoginFails.count += 1;
      return void res.status(401).json({ error: "Wrong username or password." });
    }
    startCoachSession(res);
    res.json({ ok: true });
  }));

  r.post("/coach/logout", (_req, res) => { endCoachSession(res); res.json({ ok: true }); });
  r.get("/coach/me", (req, res) => { res.json({ signedIn: isCoach(req), configured: Boolean(config.coachPasswordHash) }); });

  // ---- coach: manage videos ----
  r.get("/coach/videos", requireCoach, wrap(async (_req, res) => {
    const st = storageOr503(res); if (!st) return;
    const d = await load(st);
    res.json({
      videos: [...d.videos].sort((a, b) => b.createdAt - a.createdAt)
        .map(({ id, note, title, createdAt, size, status, spec, link, public: isPublic }) => ({ id, note, title: title ?? "", createdAt, size, status, puzzles: spec?.puzzles.length ?? 0, public: Boolean(isPublic), link: link ?? "" })),
    });
  }));

  r.post("/coach/videos", requireCoach, wrap(async (req, res) => {
    const st = storageOr503(res); if (!st) return;
    const body = z.object({
      note: z.string().trim().max(200).default(""),
      title: z.string().trim().max(100).optional(),
      password: passwordSchema,
      size: z.number().int().positive(),
      contentType: z.literal("video/mp4"),
    }).safeParse(req.body);
    if (!body.success) return void res.status(400).json({ error: body.error.issues[0]?.message ?? "Invalid upload." });
    if (body.data.size > config.maxVideoBytes) return void res.status(413).json({ error: `That file is too large (limit ${Math.round(config.maxVideoBytes / 1048576)} MB).` });
    const id = newId();
    const pw = await hashPassword(body.data.password);
    await mutate(st, (d) => { d.videos.push({ id, note: body.data.note, ...(body.data.title ? { title: body.data.title } : {}), createdAt: Date.now(), size: body.data.size, key: keyFor(id), status: "uploading", pw }); });
    const upload = await st.uploadTarget(keyFor(id), "video/mp4");
    res.json({ id, upload });
  }));

  r.post("/coach/videos/:id/complete", requireCoach, wrap(async (req, res) => {
    const st = storageOr503(res); if (!st) return;
    const rec = (await load(st)).videos.find((v) => v.id === idOf(req));
    if (!rec) return void res.status(404).json({ error: "No such video." });
    const info = await st.stat(rec.key);
    if (!info) return void res.status(409).json({ error: "The upload didn't arrive. Please try again." });
    if (info.size > config.maxVideoBytes) {
      await st.remove(rec.key);
      await mutate(st, (d) => { d.videos = d.videos.filter((v) => v.id !== rec.id); });
      return void res.status(413).json({ error: "That file is too large." });
    }
    await mutate(st, (d) => { const v = d.videos.find((x) => x.id === rec.id); if (v) { v.status = "ready"; v.size = info.size; } });
    res.json({ ok: true });
  }));

  r.patch("/coach/videos/:id", requireCoach, wrap(async (req, res) => {
    const st = storageOr503(res); if (!st) return;
    const body = z.object({ note: z.string().trim().max(200).optional(), title: z.string().trim().max(100).optional(), link: z.union([z.literal(""), z.string().regex(/^\/lessons\/[a-z0-9-]+\/$/, "Use a page address like /lessons/my-lesson/")]).optional(), password: passwordSchema.optional(), public: z.boolean().optional() })
      .refine((b) => b.note !== undefined || b.title !== undefined || b.link !== undefined || b.password !== undefined || b.public !== undefined, "Nothing to change.").safeParse(req.body);
    if (!body.success) return void res.status(400).json({ error: body.error.issues[0]?.message ?? "Invalid change." });
    if (!(await load(st)).videos.some((v) => v.id === idOf(req))) return void res.status(404).json({ error: "No such video." });
    const pw = body.data.password ? await hashPassword(body.data.password) : undefined;
    await mutate(st, (d) => {
      const v = d.videos.find((x) => x.id === idOf(req));
      if (!v) return;
      if (body.data.note !== undefined) v.note = body.data.note;
      if (body.data.link !== undefined) { if (body.data.link) v.link = body.data.link; else delete v.link; }
      if (body.data.title !== undefined) { if (body.data.title) v.title = body.data.title; else delete v.title; }
      if (pw) v.pw = pw;
      if (body.data.public !== undefined) { if (body.data.public) v.public = true; else delete v.public; }
    });
    res.json({ ok: true });
  }));

  r.delete("/coach/videos/:id", requireCoach, wrap(async (req, res) => {
    const st = storageOr503(res); if (!st) return;
    const rec = (await load(st)).videos.find((v) => v.id === idOf(req));
    if (!rec) return void res.status(404).json({ error: "No such video." });
    await st.remove(rec.key);
    await mutate(st, (d) => { d.videos = d.videos.filter((v) => v.id !== rec.id); });
    await mutateP(st, (d) => { delete d.lessons[rec.id]; });
    res.json({ ok: true });
  }));

  r.get("/coach/videos/:id/play", requireCoach, wrap(async (req, res) => {
    const st = storageOr503(res); if (!st) return;
    const rec = (await load(st)).videos.find((v) => v.id === idOf(req) && v.status === "ready");
    if (!rec) return void res.status(404).json({ error: "No such video." });
    res.json({ url: await st.readUrl(rec.key, config.videoLinkTtlSeconds), expiresIn: config.videoLinkTtlSeconds, spec: rec.spec ?? null });
  }));

  // ---- coach: attach / read / remove the interactive-lesson spec ----
  r.get("/coach/videos/:id/spec", requireCoach, wrap(async (req, res) => {
    const st = storageOr503(res); if (!st) return;
    const rec = (await load(st)).videos.find((v) => v.id === idOf(req));
    if (!rec) return void res.status(404).json({ error: "No such video." });
    res.json({ spec: rec.spec ?? null });
  }));

  r.put("/coach/videos/:id/spec", requireCoach, wrap(async (req, res) => {
    const st = storageOr503(res); if (!st) return;
    if (!(await load(st)).videos.some((v) => v.id === idOf(req))) return void res.status(404).json({ error: "No such video." });
    const raw = (req.body as { spec?: unknown } | undefined)?.spec;
    if (raw === null) {
      await mutate(st, (d) => { const v = d.videos.find((x) => x.id === idOf(req)); if (v) delete v.spec; });
      return void res.json({ ok: true, puzzles: 0 });
    }
    const parsed = lessonSpecSchema.safeParse(raw);
    if (!parsed.success) return void res.status(400).json({ error: parsed.error.issues[0]?.message ?? "That lesson file isn't valid." });
    await mutate(st, (d) => { const v = d.videos.find((x) => x.id === idOf(req)); if (v) v.spec = parsed.data; });
    res.json({ ok: true, puzzles: parsed.data.puzzles.length });
  }));

  // ---- public: the feed shows only that a video exists and when it was posted ----
  r.get("/videos", publicLimiter, wrap(async (_req, res) => {
    const st = getStorage();
    if (!st) return void res.json({ videos: [] });
    const d = await load(st);
    res.json({
      videos: d.videos.filter((v) => v.status === "ready").sort((a, b) => b.createdAt - a.createdAt)
        .map((v) => ({ id: v.id, ...(v.title ? { title: v.title } : {}), ...(v.link ? { link: v.link } : {}), createdAt: v.createdAt, interactive: Boolean(v.spec), public: Boolean(v.public) })),
    });
  }));

  r.get("/videos/:id", publicLimiter, wrap(async (req, res) => {
    const st = getStorage();
    const rec = st ? (await load(st)).videos.find((v) => v.id === idOf(req) && v.status === "ready") : undefined;
    if (!rec) return void res.status(404).json({ error: "This video isn't available." });
    res.json({ id: rec.id, ...(rec.title ? { title: rec.title } : {}), ...(rec.link ? { link: rec.link } : {}), createdAt: rec.createdAt, interactive: Boolean(rec.spec), public: Boolean(rec.public) });
  }));

  // ---- student progress (cloud copy of "where did this child stop") ----
  const progressLimiter = rateLimit({ windowMs: 60_000, limit: 90, standardHeaders: true, legacyHeaders: false, message: { error: "Too many saves. Please wait a minute." } });
  const lessonOf = async (st: Storage, id: string) => (await load(st)).videos.find((v) => v.id === id.slice(0, 40) && v.status === "ready" && v.spec);

  r.get("/videos/:id/progress", progressLimiter, wrap(async (req, res) => {
    const st = getStorage();
    const rec = st ? await lessonOf(st, idOf(req)) : undefined;
    const name = nameSchema.safeParse(String(req.query.name ?? ""));
    if (!st || !rec || !name.success) return void res.status(404).json({ error: "No such lesson." });
    const p = (await loadP(st)).lessons[rec.id]?.[nameKey(name.data)];
    res.json(p ? { found: true, name: p.name, solved: p.solved, position: p.position } : { found: false, solved: [], position: 0 });
  }));

  r.put("/videos/:id/progress", progressLimiter, wrap(async (req, res) => {
    const st = getStorage();
    const rec = st ? await lessonOf(st, idOf(req)) : undefined;
    if (!st || !rec || !rec.spec) return void res.status(404).json({ error: "No such lesson." });
    const total = rec.spec.puzzles.length;
    const body = z.object({
      name: nameSchema,
      solved: z.array(z.number().int().min(0).max(total - 1)).max(total),
      position: z.number().min(0).max(24 * 3600),
      reset: z.boolean().optional(), // "Start over": replace instead of merge
    }).safeParse(req.body);
    if (!body.success) return void res.status(400).json({ error: body.error.issues[0]?.message ?? "Invalid progress." });
    const key = nameKey(body.data.name);
    const ok = await mutateP(st, (d) => {
      const lesson = (d.lessons[rec.id] ??= {});
      if (!lesson[key] && Object.keys(lesson).length >= MAX_STUDENTS_PER_LESSON) return false;
      const old = lesson[key];
      // progress only moves forward: a stale tab can't wipe what another device saved
      const solved = [...new Set([...(body.data.reset ? [] : old?.solved ?? []), ...body.data.solved])].sort((a, b) => a - b);
      lesson[key] = { name: old?.name ?? body.data.name, solved, position: body.data.position, updatedAt: Date.now() };
      return true;
    });
    if (!ok) return void res.status(429).json({ error: "This lesson has too many students saved." });
    res.json({ ok: true });
  }));

  r.get("/coach/videos/:id/progress", requireCoach, wrap(async (req, res) => {
    const st = storageOr503(res); if (!st) return;
    const rec = (await load(st)).videos.find((v) => v.id === idOf(req));
    if (!rec) return void res.status(404).json({ error: "No such video." });
    const lesson = (await loadP(st)).lessons[rec.id] ?? {};
    res.json({
      total: rec.spec?.puzzles.length ?? 0,
      students: Object.entries(lesson).map(([key, p]) => ({ key, name: p.name, solved: p.solved.length, updatedAt: p.updatedAt })).sort((a, b) => b.updatedAt - a.updatedAt),
    });
  }));

  r.delete("/coach/videos/:id/progress/:key", requireCoach, wrap(async (req, res) => {
    const st = storageOr503(res); if (!st) return;
    await mutateP(st, (d) => { const l = d.lessons[idOf(req)]; if (l) delete l[String(req.params.key)]; });
    res.json({ ok: true });
  }));

  // ---- public videos: no password, but only for videos the coach made public ----
  r.get("/videos/:id/watch", publicLimiter, wrap(async (req, res) => {
    const st = getStorage();
    const rec = st ? (await load(st)).videos.find((v) => v.id === idOf(req).slice(0, 40) && v.status === "ready" && v.public) : undefined;
    if (!rec || !st) return void res.status(404).json({ error: "This video isn't public." }); // same answer for private and missing
    res.json({ url: await st.readUrl(rec.key, config.videoLinkTtlSeconds), expiresIn: config.videoLinkTtlSeconds, spec: rec.spec ?? null });
  }));

  // ---- public: password -> short-lived watch link ----
  r.post("/videos/:id/unlock", unlockLimiter, wrap(async (req, res) => {
    const st = getStorage();
    if (!st) return void res.status(503).json({ error: "Videos are not set up yet." });
    const body = z.object({ password: z.string().min(1).max(200) }).safeParse(req.body);
    if (!body.success) return void res.status(400).json({ error: "Enter the password." });
    const id = idOf(req).slice(0, 40);
    const ipKey = `${req.ip}|${id}`;
    if (blocked(perIpVideo, ipKey, IP_MAX) || blocked(perVideo, id, VIDEO_MAX)) {
      return void res.status(429).json({ error: "Too many wrong tries. Please wait a few minutes and try again." });
    }
    const rec = (await load(st)).videos.find((v) => v.id === id && v.status === "ready");
    const ok = rec ? await verifyPassword(body.data.password, rec.pw) : await fakeVerify(body.data.password);
    if (!rec || !ok) {
      addFail(perIpVideo, ipKey, IP_WINDOW);
      addFail(perVideo, id, VIDEO_WINDOW);
      return void res.status(403).json({ error: "That password didn't work." });
    }
    perIpVideo.delete(ipKey);
    // The spec is only sent after the right password (it contains the answers).
    res.json({ url: await st.readUrl(rec.key, config.videoLinkTtlSeconds), expiresIn: config.videoLinkTtlSeconds, spec: rec.spec ?? null });
  }));

  return r;
}

/** Remove uploads that were started but never finished (e.g. the browser was closed). */
export async function cleanupStaleUploads() {
  const st = getStorage();
  if (!st) return;
  try {
    const cutoff = Date.now() - 24 * 3600_000;
    const stale = (await load(st)).videos.filter((v) => v.status === "uploading" && v.createdAt < cutoff);
    if (!stale.length) return;
    for (const v of stale) await st.remove(v.key).catch(() => undefined);
    await mutate(st, (d) => { d.videos = d.videos.filter((v) => !(v.status === "uploading" && v.createdAt < cutoff)); });
  } catch (e) {
    console.error("video cleanup failed:", (e as Error).message);
  }
}
