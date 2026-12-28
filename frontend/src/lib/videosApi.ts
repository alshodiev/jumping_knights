import { API_URL } from "./api";
import type { LessonSpec } from "./lesson";

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function request<T>(path: string, init: { method?: string; body?: unknown; keepalive?: boolean } = {}): Promise<T> {
  const method = init.method ?? "GET";
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET") headers["X-JK-CSRF"] = "1"; // the server only accepts changes that carry this
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method,
      headers,
      credentials: "include", // sends the coach's sign-in cookie
      keepalive: init.keepalive,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    throw new ApiError(0, "We couldn't reach the server. Please check your connection and try again.");
  }
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new ApiError(res.status, data.error ?? `Something went wrong (${res.status}).`);
  return data;
}

// ---------- public ----------
export interface PublicVideo { id: string; createdAt: number; interactive?: boolean; public?: boolean; title?: string; link?: string }
export const listVideos = () => request<{ videos: PublicVideo[] }>("/api/videos").then((r) => r.videos);
export const getVideo = (id: string) => request<PublicVideo>(`/api/videos/${encodeURIComponent(id)}`);
export const watchPublicVideo = (id: string) =>
  request<{ url: string; expiresIn: number; spec: LessonSpec | null }>(`/api/videos/${encodeURIComponent(id)}/watch`);
export interface Progress { found: boolean; solved: number[]; position: number }
export const getProgress = (id: string, name: string) => request<Progress>(`/api/videos/${encodeURIComponent(id)}/progress?name=${encodeURIComponent(name)}`);
export const putProgress = (id: string, b: { name: string; solved: number[]; position: number; reset?: boolean }, keepalive = false) =>
  request<{ ok: true }>(`/api/videos/${encodeURIComponent(id)}/progress`, { method: "PUT", body: b, keepalive });
export const coachStudents = (id: string) => request<{ total: number; students: { key: string; name: string; solved: number; updatedAt: number }[] }>(`/api/coach/videos/${id}/progress`);
export const coachRemoveStudent = (id: string, key: string) => request<{ ok: true }>(`/api/coach/videos/${id}/progress/${encodeURIComponent(key)}`, { method: "DELETE" });
export const unlockVideo = (id: string, password: string) =>
  request<{ url: string; expiresIn: number; spec: LessonSpec | null }>(`/api/videos/${encodeURIComponent(id)}/unlock`, { method: "POST", body: { password } });

// ---------- coach ----------
export interface CoachVideo { id: string; note: string; createdAt: number; size: number; status: "uploading" | "ready"; puzzles?: number; public?: boolean; title?: string; link?: string }
export interface UploadTarget { url: string; method: string; headers: Record<string, string> }

export const coachMe = () => request<{ signedIn: boolean; configured: boolean }>("/api/coach/me");
export const coachLogin = (username: string, password: string) => request<{ ok: true }>("/api/coach/login", { method: "POST", body: { username, password } });
export const coachLogout = () => request<{ ok: true }>("/api/coach/logout", { method: "POST" });
export const coachList = () => request<{ videos: CoachVideo[] }>("/api/coach/videos").then((r) => r.videos);
export const coachCreate = (b: { note: string; title?: string; password: string; size: number }) =>
  request<{ id: string; upload: UploadTarget }>("/api/coach/videos", { method: "POST", body: { ...b, contentType: "video/mp4" } });
export const coachComplete = (id: string) => request<{ ok: true }>(`/api/coach/videos/${id}/complete`, { method: "POST" });
export const coachPatch = (id: string, b: { note?: string; title?: string; link?: string; password?: string; public?: boolean }) => request<{ ok: true }>(`/api/coach/videos/${id}`, { method: "PATCH", body: b });
export const coachDelete = (id: string) => request<{ ok: true }>(`/api/coach/videos/${id}`, { method: "DELETE" });
export const coachPlay = (id: string) => request<{ url: string; expiresIn: number; spec: LessonSpec | null }>(`/api/coach/videos/${id}/play`);
export const coachSetSpec = (id: string, spec: LessonSpec | null) => request<{ ok: true; puzzles: number }>(`/api/coach/videos/${id}/spec`, { method: "PUT", body: { spec } });

/** Sends the file straight to storage (not through our server), with progress. */
export function uploadFile(target: UploadTarget, file: File, onProgress: (fraction: number) => void, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open(target.method, target.url);
    for (const [k, v] of Object.entries(target.headers)) x.setRequestHeader(k, v);
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    x.onload = () => (x.status >= 200 && x.status < 300 ? resolve() : reject(new Error(`The upload was refused (${x.status}). Please try again.`)));
    x.onerror = () => reject(new Error("The upload was interrupted. Check your connection and try again. If it keeps failing, the storage bucket's CORS settings may be missing."));
    x.onabort = () => reject(new Error("Upload cancelled."));
    signal?.addEventListener("abort", () => x.abort());
    x.send(file);
  });
}
