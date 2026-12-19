import { randomBytes } from "node:crypto";
import type { Express, Request, RequestHandler, Response } from "express";
import { requireUser, userOf } from "./auth";
import { db } from "./db";
import { finishInterview } from "./projects";

/**
 * Interview sessions shared between two tabs:
 *
 *   consultant  POST /api/interviews              create a session for a project they own
 *   (signed in, GET  /api/interviews/:id/events   watch it live (Server-Sent Events)
 *    owner)     POST /api/interviews/:id/end      ask the interviewee's tab to hang up
 *               POST /api/interviews/:id/questions  edit the questions before the call starts
 *   interviewee GET  /api/interviews/:id          load the config (and see "end"), then run the call
 *   (the link)  POST /api/interviews/:id/state    publish the call's state as it changes
 *
 * The link needs no sign-in. It works for 24 hours or until the call ends,
 * whichever comes first; requireInterview applies the same rule to the call's
 * own API (token, avatar, question updates).
 *
 * The call itself (microphone, Higgs Realtime, avatar audio) runs in the
 * interviewee's tab; this relays it, and when the call ends it saves the
 * transcript and re-runs thesis validation (finishInterview). Sessions live in
 * memory, so a server restart forgets calls that have not ended yet.
 */

interface Session {
  id: string;
  createdAt: number;
  /** Whatever the consultant's tab sent: the CallController config and display names. */
  config: unknown;
  display: unknown;
  /** The latest CallState from the interviewee's tab. */
  state: unknown;
  endRequested: boolean;
  watchers: Set<Response>;
  /** The Clerk user who created it, the project's owner. */
  owner: string;
  /** Where the call is saved when it ends (sent by the consultant's tab). */
  projectId: string;
  interviewId: string;
  saved: boolean;
}

const sessions = new Map<string, Session>();
const MAX_SESSIONS = 200;

function snapshot(s: Session) {
  const questions = (s.config as { questions?: unknown } | null)?.questions;
  return { id: s.id, createdAt: s.createdAt, display: s.display, state: s.state, endRequested: s.endRequested, questions };
}

const phaseOf = (s: Session) => (s.state as { phase?: string } | null)?.phase ?? "idle";

const LINK_TTL_MS = 24 * 60 * 60 * 1000;
const expired = (s: Session) => phaseOf(s) === "ended" || Date.now() - s.createdAt > LINK_TTL_MS;

/** The session for an interviewee's request, or undefined after answering 404 / 410. */
function openLink(id: unknown, res: Response): Session | undefined {
  const s = sessions.get(String(id ?? ""));
  if (!s) res.status(404).json({ error: "This interview link is not valid (or the server restarted)." });
  else if (expired(s)) res.status(410).json({ error: "This interview link has expired." });
  else return s;
}

/** For the call's API: `interviewId` (body or query) must name a live link. */
export const requireInterview: RequestHandler = (req, res, next) => {
  if (openLink(req.body?.interviewId ?? req.query.interviewId, res)) next();
};

/** The session for its owner's request (after requireUser), or undefined after answering 404 / 403. */
function ownSession(req: Request, res: Response): Session | undefined {
  const s = sessions.get(String(req.params.id));
  if (!s) res.status(404).json({ error: "unknown interview" });
  else if (s.owner !== res.locals.userId) res.status(403).json({ error: "This interview belongs to another user." });
  else return s;
}

function broadcast(s: Session): void {
  const data = `data: ${JSON.stringify(snapshot(s))}\n\n`;
  for (const res of s.watchers) res.write(data);
}

export function registerInterviewRoutes(app: Express): void {
  app.post("/api/interviews", requireUser, async (req, res) => {
    const { config, display, projectId, interviewId } = req.body ?? {};
    if (!config) return res.status(400).json({ error: "config required" });
    // The call is saved into projectId when it ends, so it must be the user's own project.
    const d = db();
    if (projectId && d) {
      try {
        const [row] = await d.exec("select owner from projects where id = $1", [String(projectId)]);
        if (row?.owner !== res.locals.userId) return res.status(403).json({ error: "This project belongs to another user." });
      } catch (err) {
        return res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
      }
    }
    if (sessions.size >= MAX_SESSIONS) {
      const oldest = [...sessions.values()].sort((a, b) => a.createdAt - b.createdAt)[0];
      if (oldest) sessions.delete(oldest.id);
    }
    const id = randomBytes(8).toString("hex");
    sessions.set(id, {
      id,
      createdAt: Date.now(),
      config,
      display: display ?? {},
      state: null,
      endRequested: false,
      watchers: new Set(),
      owner: res.locals.userId,
      projectId: String(projectId ?? ""),
      interviewId: String(interviewId ?? ""),
      saved: false,
    });
    return res.json({ id });
  });

  app.get("/api/interviews/:id", async (req, res) => {
    // The owner's dashboard keeps reading how the call went after the link expires.
    const s = sessions.get(req.params.id);
    const owner = s && expired(s) && (await userOf(req)) === s.owner;
    if (!owner && !openLink(req.params.id, res)) return;
    return res.json({ ...snapshot(s!), config: s!.config });
  });

  app.post("/api/interviews/:id/state", (req, res) => {
    const s = openLink(req.params.id, res);
    if (!s) return;
    s.state = req.body?.state ?? null;
    broadcast(s);
    const st = s.state as Parameters<typeof finishInterview>[2] | null;
    // shortcut: saved on the first "ended" state, so usage reported after it (a late Haiku reply) is not recorded; fine for cents, record late usage if it matters.
    if (st?.phase === "ended" && !s.saved && s.projectId && s.interviewId) {
      s.saved = true;
      finishInterview(s.projectId, s.interviewId, st).catch((err) => console.error("after the call: saving or re-validating failed:", err));
    }
    return res.json({ ok: true, endRequested: s.endRequested });
  });

  // The consultant edited questions after sending the link: the call uses them if it has not started.
  app.post("/api/interviews/:id/questions", requireUser, (req, res) => {
    const s = ownSession(req, res);
    if (!s) return;
    const q: unknown = req.body?.questions;
    if (!Array.isArray(q) || !q.every((x) => typeof x === "string" && x.trim())) {
      return res.status(400).json({ error: "questions must be non-empty strings" });
    }
    if (phaseOf(s) !== "idle") return res.status(409).json({ error: "The call has already started." });
    s.config = { ...(s.config as object), questions: q };
    broadcast(s);
    return res.json({ ok: true });
  });

  app.post("/api/interviews/:id/end", requireUser, (req, res) => {
    const s = ownSession(req, res);
    if (!s) return;
    s.endRequested = true;
    broadcast(s);
    return res.json({ ok: true });
  });

  app.get("/api/interviews/:id/events", requireUser, (req, res) => {
    const s = ownSession(req, res);
    if (!s) return;
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    res.write(`data: ${JSON.stringify(snapshot(s))}\n\n`);
    s.watchers.add(res);
    // A comment line now and then keeps proxies from closing an idle stream.
    const ping = setInterval(() => res.write(": ping\n\n"), 15_000);
    req.on("close", () => {
      clearInterval(ping);
      s.watchers.delete(res);
    });
  });
}
