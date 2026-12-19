import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { PGlite } from "@electric-sql/pglite";
import express from "express";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { DiligenceProject } from "../frontend/src/lib/types";
import type { Exec, Transact } from "./db";

// Clerk: a token "user-…" is that user; anything else is invalid.
vi.mock("@clerk/backend", () => ({
  verifyToken: async (token: string) => {
    if (!token.startsWith("user-")) throw new Error("invalid token");
    return { sub: token };
  },
}));
// The database: Postgres in PGlite, with every migration applied.
const pg = new PGlite();
const exec: Exec = async (text, params) =>
  params?.length ? (await pg.query(text, params)).rows : ((await pg.exec(text)).at(-1)?.rows ?? []);
const tx: Transact = (fn) =>
  pg.transaction((t) => fn(async (text, params) => (params?.length ? (await t.query(text, params)).rows : ((await t.exec(text)).at(-1)?.rows ?? []))));
vi.mock("./db", () => ({ db: () => ({ exec, tx }) }));

const { migrate } = await import("./migrate");
const { registerInterviewRoutes, requireInterview } = await import("./interviews");
const { registerProjectRoutes } = await import("./projects");
const { registerUsageRoute } = await import("./usage");
const v = await import("./validation");

const project = (id: string, company = "Acme"): DiligenceProject => ({
  id, company, thesis: "", status: "Planning", networks: [], experts: [], interviews: [], updatedAt: "2026-12-19T00:00:00.000Z",
});

let server: Server;
let base = "";
const call = (method: string, path: string, user?: string, body?: unknown) =>
  fetch(`${base}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(user ? { Authorization: `Bearer ${user}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const projectsOf = async (user: string) =>
  ((await (await call("GET", "/api/projects", user)).json()) as { projects: DiligenceProject[] }).projects.map((p) => p.company);
const newInterview = async (user: string, projectId?: string) =>
  ((await (await call("POST", "/api/interviews", user, { config: { questions: ["Q?"] }, projectId })).json()) as { id: string }).id;

beforeAll(async () => {
  process.env.CLERK_SECRET_KEY = "sk_test";
  await migrate(tx);
  const app = express();
  app.use(express.json());
  registerInterviewRoutes(app);
  registerProjectRoutes(app);
  registerUsageRoute(app);
  v.registerValidationRoute(app);
  v.registerReportAdjustRoute(app);
  v.registerNextRoundRoute(app);
  v.registerInitialQuestionsRoute(app);
  // Stands in for /api/token, /api/avatar/start and /stop, /api/questions (server/index.ts uses the same guard).
  app.all("/call-api", requireInterview, (_req, res) => res.json({ ok: true }));
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
afterEach(() => vi.restoreAllMocks());

describe("sign-in", () => {
  it("every consultant API answers 401 without a valid token", async () => {
    const id = await newInterview("user-a");
    const routes: Array<[string, string]> = [
      ["GET", "/api/projects"], ["PUT", "/api/projects/p-x"], ["DELETE", "/api/projects/p-x"], ["GET", "/api/usage"],
      ["POST", "/api/thesis-validation"], ["POST", "/api/report-adjust"], ["POST", "/api/next-round"], ["POST", "/api/initial-questions"],
      ["POST", "/api/interviews"], ["POST", `/api/interviews/${id}/end`], ["GET", `/api/interviews/${id}/events`],
      ["POST", `/api/interviews/${id}/questions`],
    ];
    for (const [method, path] of routes) {
      const body = method === "GET" || method === "DELETE" ? undefined : {};
      expect((await call(method, path, undefined, body)).status, `${method} ${path}`).toBe(401);
      expect((await call(method, path, "forged", body)).status, `${method} ${path} (bad token)`).toBe(401);
    }
  });
});

describe("project ownership", () => {
  it("lists, saves and deletes only the user's own projects", async () => {
    expect((await call("PUT", "/api/projects/p-a", "user-a", project("p-a", "Alpha"))).status).toBe(200);
    expect((await call("PUT", "/api/projects/p-b", "user-b", project("p-b", "Beta"))).status).toBe(200);
    expect(await exec("select id, owner from projects order by id")).toEqual([
      { id: "p-a", owner: "user-a" },
      { id: "p-b", owner: "user-b" },
    ]);
    expect(await projectsOf("user-a")).toEqual(["Alpha"]);
    expect(await projectsOf("user-b")).toEqual(["Beta"]);

    expect((await call("PUT", "/api/projects/p-a", "user-b", project("p-a", "Stolen"))).status).toBe(403);
    expect((await call("DELETE", "/api/projects/p-a", "user-b")).status).toBe(403);
    expect(await projectsOf("user-a")).toEqual(["Alpha"]);

    expect((await call("PUT", "/api/projects/p-a", "user-a", project("p-a", "Alpha 2"))).status).toBe(200);
    expect(await projectsOf("user-a")).toEqual(["Alpha 2"]);
    expect((await call("DELETE", "/api/projects/p-a", "user-a")).status).toBe(200);
    expect(await projectsOf("user-a")).toEqual([]);
  });

  it("a project from before sign-in (no owner) cannot be changed by anyone", async () => {
    await call("PUT", "/api/projects/p-old", "user-a", project("p-old"));
    await exec("update projects set owner = null where id = 'p-old'");
    expect((await call("PUT", "/api/projects/p-old", "user-a", project("p-old"))).status).toBe(403);
    expect((await call("DELETE", "/api/projects/p-old", "user-a")).status).toBe(403);
  });

  it("usage shows only the spend on the user's projects", async () => {
    await call("PUT", "/api/projects/p-u1", "user-c", project("p-u1"));
    await call("PUT", "/api/projects/p-u2", "user-d", project("p-u2"));
    await exec(
      "insert into api_usage (project_id, source, model, cost_usd) values ('p-u1', 'Thesis validation', 'm', 1), ('p-u2', 'Thesis validation', 'm', 2)",
    );
    const rows = ((await (await call("GET", "/api/usage", "user-c")).json()) as { rows: Array<{ projectId: string; costUsd: number }> }).rows;
    expect(rows.map((r) => [r.projectId, r.costUsd])).toEqual([["p-u1", 1]]);
  });
});

describe("interview links", () => {
  it("only the project's owner creates, ends and watches an interview", async () => {
    await call("PUT", "/api/projects/p-i", "user-a", project("p-i"));
    expect((await call("POST", "/api/interviews", "user-b", { config: {}, projectId: "p-i" })).status).toBe(403);
    const id = await newInterview("user-a", "p-i");

    expect((await call("POST", `/api/interviews/${id}/end`, "user-b")).status).toBe(403);
    expect((await call("GET", `/api/interviews/${id}/events`, "user-b")).status).toBe(403);
    expect((await call("POST", `/api/interviews/${id}/questions`, "user-b", { questions: ["X?"] })).status).toBe(403);

    const ctl = new AbortController();
    const watch = await fetch(`${base}/api/interviews/${id}/events`, { headers: { Authorization: "Bearer user-a" }, signal: ctl.signal });
    expect(watch.status).toBe(200);
    ctl.abort();
    expect((await call("POST", `/api/interviews/${id}/end`, "user-a")).status).toBe(200);
  });

  it("the interviewee needs no sign-in, only a live interview id", async () => {
    const id = await newInterview("user-a");
    expect((await call("GET", `/api/interviews/${id}`)).status).toBe(200);
    expect((await call("POST", `/api/interviews/${id}/state`, undefined, { state: { phase: "live" } })).status).toBe(200);
    expect((await call("POST", "/call-api", undefined, { interviewId: id })).status).toBe(200);
    expect((await call("GET", `/call-api?interviewId=${id}`)).status).toBe(200);
    expect((await call("POST", "/call-api", undefined, {})).status).toBe(404);
    expect((await call("POST", "/call-api", undefined, { interviewId: "nope" })).status).toBe(404);
  });

  it("the link stops working once the call ends; the owner can still read it", async () => {
    const id = await newInterview("user-a");
    expect((await call("POST", `/api/interviews/${id}/state`, undefined, { state: { phase: "ended" } })).status).toBe(200);
    expect((await call("GET", `/api/interviews/${id}`)).status).toBe(410);
    expect((await call("POST", `/api/interviews/${id}/state`, undefined, { state: { phase: "live" } })).status).toBe(410);
    expect((await call("POST", "/call-api", undefined, { interviewId: id })).status).toBe(410);
    expect((await call("GET", `/api/interviews/${id}`, "user-b")).status).toBe(410);
    expect((await call("GET", `/api/interviews/${id}`, "user-a")).status).toBe(200);
  });

  it("the link stops working after 24 hours", async () => {
    const id = await newInterview("user-a");
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 23 * 3600_000);
    expect((await call("POST", "/call-api", undefined, { interviewId: id })).status).toBe(200);
    vi.spyOn(Date, "now").mockReturnValue(now + 24 * 3600_000 + 1000);
    expect((await call("GET", `/api/interviews/${id}`)).status).toBe(410);
    expect((await call("POST", "/call-api", undefined, { interviewId: id })).status).toBe(410);
  });
});
