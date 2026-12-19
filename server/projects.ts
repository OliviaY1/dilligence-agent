import type { Express } from "express";
import type {
  DiligenceProject,
  Expert,
  Interview,
  InvestmentHypothesis,
  PlanExpert,
  ResearchPlan,
  SourcedSentence,
  ThesisValidationResult,
} from "../frontend/src/lib/types";
import { UPLOADED_TOPIC } from "../frontend/src/lib/types";
import { mirror, type CallSnapshot } from "../frontend/src/lib/call-mirror";
import { deriveStatus } from "../frontend/src/lib/mock-service";
import {
  completedInterviews,
  validationInputKey,
  validationRequest,
  validationResult,
  type ValidationReply,
} from "../frontend/src/lib/validation-request";
import { requireUser } from "./auth";
import { db, type Exec, type Transact } from "./db";
import { callUsageRows, recordUsage, type CallUsage } from "./usage";
import { validateThesis } from "./validation";

export type { Exec, Transact };

/**
 * Projects in Supabase Postgres (supabase/migrations/*_init.sql).
 *
 *   GET    /api/projects       the signed-in user's projects, rebuilt from their rows
 *   PUT    /api/projects/:id   save one whole project (one transaction); 403 if another user's
 *   DELETE /api/projects/:id   delete it (the database cascades to its rows); 403 if another user's
 *
 * The dashboard works on whole DiligenceProject objects. A save splits one into
 * rows (toRows) and a load rebuilds it (fromRows). State with no table of its
 * own (plans, the validation summary, proposals) lives in projects.workspace.
 */

interface Workspace {
  networks: DiligenceProject["networks"];
  selectedExpertIds?: string[];
  /** One per round, oldest first; the last is the current plan. */
  rounds: Array<{ hypothesisIds: string[]; experts: PlanExpert[]; approved: boolean; notes?: ResearchPlan["notes"] }>;
  validation?: Omit<ThesisValidationResult, "hypotheses">;
  nextRound?: DiligenceProject["nextRound"];
  /** The findings report draft (Markdown) the team edits before exporting. */
  report?: DiligenceProject["report"];
  /** Claims edited before the first plan (rows in claims), in order. */
  draftClaimIds?: string[];
}

export interface Rows {
  project: { id: string; company: string; thesis: string; status: string; workspace: Workspace; updated_at: string };
  interviewees: Array<{
    project_id: string; id: string; crm_id: string | null; name: string; title: string;
    phone: string; description: string; source: string; position: number;
  }>;
  claims: Array<{
    project_id: string; id: string; round: number; title: string; description: string;
    evidence_needed: string; origin: string | null; status: string | null;
    confidence: string | null; rationale: string | null; rationale_sources: SourcedSentence[] | null;
  }>;
  interviews: Array<{
    project_id: string; id: string; round: number; interviewee_id: string; status: string; topic: string;
    session_id: string | null; questions: Interview["questions"]; transcript: Interview["transcript"]; position: number;
  }>;
  evidence: Array<{
    project_id: string; claim_id: string; interview_id: string; turn_id: string; quote: string; stance: string;
  }>;
}

const lower = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** Split a project into table rows. */
export function toRows(p: DiligenceProject): Rows {
  const plans = [...(p.pastRounds ?? []).map((r) => r.plan), ...(p.plan ? [p.plan] : [])];
  const ivRounds = [...(p.pastRounds ?? []).map((r) => r.interviews), p.interviews];
  const v = p.thesisValidation;
  const assessed = new Map((v?.hypotheses ?? []).map((h) => [h.id, h]));

  // shortcut: a hypothesis id that repeats in a later round is stored once (the
  // first, as allHypotheses shows it); give rounds unique ids if that ever matters.
  const claims: Rows["claims"] = [];
  const addClaim = (h: InvestmentHypothesis) => {
    if (claims.some((c) => c.id === h.id)) return;
    const a = assessed.get(h.id);
    claims.push({
      project_id: p.id, id: h.id, round: h.round ?? 1, title: h.title, description: h.description,
      evidence_needed: h.evidence, origin: h.origin ?? null,
      status: a?.assessment ?? null, confidence: a?.confidence ?? null, rationale: a?.rationale ?? null,
      rationale_sources: a?.sentences ?? null,
    });
  };
  plans.forEach((plan) => plan.hypotheses.forEach(addClaim));
  // Before the first plan, the claims edited on the Claims page.
  const drafts = p.plan ? undefined : p.draftClaims;
  drafts?.forEach(addClaim);

  const interviews: Rows["interviews"] = ivRounds.flatMap((ivs, r) =>
    ivs.map((iv, i) => ({
      project_id: p.id, id: iv.id, round: r + 1, interviewee_id: iv.expertId, status: iv.status, topic: iv.topic,
      session_id: iv.sessionId ?? null, questions: iv.questions, transcript: iv.transcript, position: i,
    })),
  );

  // Evidence counts only while its claim, its interview and the interviewee exist:
  // a contact deleted as unreliable keeps their transcript but loses their evidence.
  const contactIds = new Set(p.experts.map((e) => e.id));
  const ivById = new Map(interviews.map((iv) => [iv.id, iv]));
  const evidence: Rows["evidence"] = (v?.hypotheses ?? []).flatMap((h) =>
    claims.some((c) => c.id === h.id)
      ? h.evidence.flatMap((e) => {
          const iv = ivById.get(e.interviewId);
          if (!iv || !contactIds.has(iv.interviewee_id)) return [];
          // Results saved before turnId existed: find the sentence by its quote.
          const turnId =
            e.turnId ??
            iv.transcript.find((t) => t.speaker === "expert" && lower(t.text).includes(lower(e.quote)))?.id;
          if (!turnId) return [];
          return [{ project_id: p.id, claim_id: h.id, interview_id: iv.id, turn_id: turnId, quote: e.quote, stance: e.stance }];
        })
      : [],
  );

  const validation = v ? (({ hypotheses: _h, ...rest }) => rest)(v) : undefined;
  return {
    project: {
      id: p.id, company: p.company, thesis: p.thesis, status: p.status, updated_at: p.updatedAt,
      workspace: {
        networks: p.networks,
        ...(p.selectedExpertIds ? { selectedExpertIds: p.selectedExpertIds } : {}),
        rounds: plans.map((pl) => ({
          hypothesisIds: pl.hypotheses.map((h) => h.id), experts: pl.experts, approved: pl.approved,
          ...(pl.notes ? { notes: pl.notes } : {}),
        })),
        ...(validation ? { validation } : {}),
        ...(p.nextRound ? { nextRound: p.nextRound } : {}),
        ...(p.report ? { report: p.report } : {}),
        ...(drafts ? { draftClaimIds: drafts.map((h) => h.id) } : {}),
      },
    },
    interviewees: p.experts.map((e, i) => ({
      project_id: p.id, id: e.id, crm_id: e.crmId ?? null, name: e.name, title: e.title, phone: e.phone,
      description: e.description, source: e.source, position: i,
    })),
    claims,
    interviews,
    evidence,
  };
}

/** Rebuild a project from its rows (children already filtered to this project). */
export function fromRows(r: Rows): DiligenceProject {
  const ws = r.project.workspace;
  const claim = new Map(r.claims.map((c) => [c.id, c]));
  const hypothesis = (c: Rows["claims"][number]): InvestmentHypothesis => ({
    id: c.id, title: c.title, description: c.description, evidence: c.evidence_needed,
    ...(c.origin !== null ? { origin: c.origin } : {}),
    ...(c.round > 1 ? { round: c.round } : {}),
  });
  const byPosition = <T extends { position: number }>(a: T, b: T) => a.position - b.position;
  const interview = (iv: Rows["interviews"][number]): Interview => ({
    id: iv.id, expertId: iv.interviewee_id, status: iv.status as Interview["status"], topic: iv.topic,
    questions: iv.questions, transcript: iv.transcript,
    ...(iv.session_id !== null ? { sessionId: iv.session_id } : {}),
  });
  const roundOf = (n: number) => r.interviews.filter((iv) => iv.round === n).sort(byPosition).map(interview);
  const rounds = ws.rounds.map((rd, i) => ({
    plan: {
      hypotheses: rd.hypothesisIds.flatMap((id) => (claim.has(id) ? [hypothesis(claim.get(id)!)] : [])),
      experts: rd.experts,
      approved: rd.approved,
      ...(rd.notes ? { notes: rd.notes } : {}),
    },
    interviews: roundOf(i + 1),
  }));
  const current = rounds.at(-1);

  const p: DiligenceProject = {
    id: r.project.id,
    company: r.project.company,
    thesis: r.project.thesis,
    status: r.project.status as DiligenceProject["status"],
    networks: ws.networks,
    experts: [...r.interviewees].sort(byPosition).map(
      (e): Expert => ({
        id: e.id, name: e.name, title: e.title, phone: e.phone, description: e.description,
        source: e.source as Expert["source"], ...(e.crm_id !== null ? { crmId: e.crm_id } : {}),
      }),
    ),
    interviews: current ? current.interviews : roundOf(1),
    updatedAt: new Date(r.project.updated_at).toISOString(),
  };
  if (current) p.plan = current.plan;
  if (rounds.length > 1) p.pastRounds = rounds.slice(0, -1);
  if (ws.selectedExpertIds) p.selectedExpertIds = ws.selectedExpertIds;
  if (ws.nextRound) p.nextRound = ws.nextRound;
  if (ws.report) p.report = ws.report;
  if (ws.draftClaimIds) {
    p.draftClaims = ws.draftClaimIds.flatMap((id) => (claim.has(id) ? [hypothesis(claim.get(id)!)] : []));
  }
  if (ws.validation) {
    p.thesisValidation = {
      ...ws.validation,
      // The app's hypothesis order: by round, first occurrence of each id.
      hypotheses: [...new Set(ws.rounds.flatMap((rd) => rd.hypothesisIds))]
        .flatMap((id) => (claim.get(id)?.status != null ? [claim.get(id)!] : []))
        .map((c) => ({
          id: c.id,
          assessment: c.status as ThesisValidationResult["hypotheses"][number]["assessment"],
          confidence: (c.confidence ?? "low") as "high" | "medium" | "low",
          rationale: c.rationale ?? "",
          ...(c.rationale_sources ? { sentences: c.rationale_sources } : {}),
          evidence: r.evidence
            .filter((e) => e.claim_id === c.id)
            .map((e) => ({
              interviewId: e.interview_id, turnId: e.turn_id, quote: e.quote,
              stance: e.stance as "support" | "contradict" | "neutral",
            })),
        })),
    };
  }
  return p;
}


// Each child table takes all of a project's rows as one JSON array parameter. The ::text
// keeps the postgres driver from JSON-encoding the (already JSON) string a second time.
const insertAll = (table: string) =>
  `insert into ${table} select * from jsonb_populate_recordset(null::${table}, $1::text::jsonb)`;

/** Save as `owner`, who becomes the owner of a new project. False (nothing written) if another user owns it. */
export async function saveProject(tx: Transact, p: DiligenceProject, owner: string): Promise<boolean> {
  return tx((exec) => writeProject(exec, p, owner));
}

/**
 * Save inside an open transaction; locks the project row first (see lockProject).
 * With `owner`, writes only a new project or one `owner` owns; without (the server
 * itself, after a call), any project. False if nothing was written.
 */
async function writeProject(exec: Exec, incoming: DiligenceProject, owner?: string): Promise<boolean> {
  await lockProject(exec, incoming.id);
  // A browser that has not seen the newest validation (e.g. the one run after a call) must not undo it.
  const [cur] = await loadProjects(exec, incoming.id);
  const newer = cur?.thesisValidation;
  const p = newer && (!incoming.thesisValidation || incoming.thesisValidation.at < newer.at)
    ? { ...incoming, thesisValidation: newer }
    : incoming;
  const r = toRows(p);
  // The owner check is in the upsert itself, so two users saving a new id at once cannot both win.
  const written = await exec(
    `insert into projects (id, company, thesis, status, workspace, updated_at, owner)
     values ($1, $2, $3, $4, $5::text::jsonb, $6::timestamptz, $7)
     on conflict (id) do update set company = excluded.company, thesis = excluded.thesis,
       status = excluded.status, workspace = excluded.workspace, updated_at = excluded.updated_at
     where $7::text is null or projects.owner = $7
     returning 1`,
    [r.project.id, r.project.company, r.project.thesis, r.project.status, JSON.stringify(r.project.workspace), r.project.updated_at, owner ?? null],
  );
  if (!written.length) return false;
  // Replace the children: the project object is the whole truth for its rows.
  for (const table of ["evidence", "interviews", "claims", "interviewees"]) {
    await exec(`delete from ${table} where project_id = $1`, [p.id]);
  }
  await exec(insertAll("interviewees"), [JSON.stringify(r.interviewees)]);
  await exec(insertAll("claims"), [JSON.stringify(r.claims)]);
  await exec(insertAll("interviews"), [JSON.stringify(r.interviews)]);
  await exec(
    `insert into evidence (project_id, claim_id, interview_id, turn_id, quote, stance)
     select project_id, claim_id, interview_id, turn_id, quote, stance
     from jsonb_populate_recordset(null::evidence, $1::text::jsonb)`,
    [JSON.stringify(r.evidence)],
  );
  return true;
}

/** Writes to one project wait for each other (no-op for a project not saved yet). */
const lockProject = (exec: Exec, id: string) => exec("select 1 from projects where id = $1 for update", [id]);

/** The one project with `id`, or every project of `owner`, or (neither) every project. */
export async function loadProjects(exec: Exec, id?: string, owner?: string): Promise<DiligenceProject[]> {
  const mine = id ? " where id = $1" : owner ? " where owner = $1" : "";
  const where = mine && ` where project_id in (select id from projects${mine})`;
  const args = id ? [id] : owner ? [owner] : [];
  const [projects, interviewees, claims, interviews, evidence] = await Promise.all([
    exec(`select * from projects${mine} order by updated_at desc`, args),
    exec(`select * from interviewees${where}`, args),
    exec(`select * from claims${where}`, args),
    exec(`select * from interviews${where}`, args),
    exec(`select * from evidence${where} order by id`, args),
  ]);
  const of = <T extends { project_id: string }>(rows: T[], id: string) => rows.filter((x) => x.project_id === id);
  // shortcut: loads all of a user's projects on each request; page it once one user has many.
  return projects.map((project) =>
    fromRows({
      project,
      interviewees: of(interviewees, project.id),
      claims: of(claims, project.id),
      interviews: of(interviews, project.id),
      evidence: of(evidence, project.id),
    }),
  );
}

/**
 * A call ended (server/interviews.ts): write it into its interview, then re-run Claude's
 * thesis validation, so evidence and claim status update after every call, with or
 * without a dashboard open. `d` and `validate` are parameters for tests.
 */
export async function finishInterview(
  projectId: string,
  interviewId: string,
  state: CallSnapshot,
  d = db(),
  validate: (body: ReturnType<typeof validationRequest>) => Promise<ValidationReply> = validateThesis as never,
): Promise<void> {
  if (!d) return;
  await recordUsage(projectId, callUsageRows(state.usage as CallUsage | undefined), d.exec);
  /** Read, change and save one project in one transaction. */
  const change = async (fn: (p: DiligenceProject) => DiligenceProject) => {
    let out: DiligenceProject | undefined;
    await d.tx(async (exec) => {
      await lockProject(exec, projectId);
      const [p] = await loadProjects(exec, projectId);
      if (p) await writeProject(exec, (out = fn(p)));
    });
    return out;
  };
  const touched = (p: DiligenceProject) => ({ ...p, status: deriveStatus(p), updatedAt: new Date().toISOString() });

  const p = await change((p) =>
    touched({
      ...p,
      // An uploaded transcript is the consultant's record: a call on the old link must not replace it.
      interviews: p.interviews.map((iv) => (iv.id === interviewId && iv.topic !== UPLOADED_TOPIC ? mirror(iv, state) : iv)),
    }),
  );
  if (!p || !completedInterviews(p).length || p.thesisValidation?.inputKey === validationInputKey(p)) return;
  const result = validationResult(p, await validate(validationRequest(p)));
  // Saved on the latest copy, so edits made while Claude worked are kept.
  await change((cur) => touched({ ...cur, thesisValidation: result }));
}

const NO_DB = { error: "No DATABASE_URL in .env (Supabase → Connect → Session pooler)." };
const NOT_YOURS = { error: "This project belongs to another user." };
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function registerProjectRoutes(app: Express): void {
  app.get("/api/projects", requireUser, async (_req, res) => {
    const d = db();
    if (!d) return res.status(503).json(NO_DB);
    try {
      return res.json({ projects: await loadProjects(d.exec, undefined, res.locals.userId) });
    } catch (err) {
      console.error("load projects error:", err);
      return res.status(500).json({ error: errText(err) });
    }
  });

  app.put("/api/projects/:id", requireUser, async (req, res) => {
    const d = db();
    if (!d) return res.status(503).json(NO_DB);
    const p = req.body as DiligenceProject | undefined;
    if (!p || typeof p !== "object" || p.id !== req.params.id || typeof p.company !== "string") {
      return res.status(400).json({ error: "Body must be the project, with the id from the URL." });
    }
    try {
      if (!(await saveProject(d.tx, p, res.locals.userId))) return res.status(403).json(NOT_YOURS);
      return res.json({ ok: true });
    } catch (err) {
      console.error("save project error:", err);
      return res.status(500).json({ error: errText(err) });
    }
  });

  app.delete("/api/projects/:id", requireUser, async (req, res) => {
    const d = db();
    if (!d) return res.status(503).json(NO_DB);
    try {
      const [row] = await d.exec("select owner from projects where id = $1", [req.params.id]);
      if (row && row.owner !== res.locals.userId) return res.status(403).json(NOT_YOURS);
      await d.exec("delete from projects where id = $1 and owner = $2", [req.params.id, res.locals.userId]);
      return res.json({ ok: true });
    } catch (err) {
      console.error("delete project error:", err);
      return res.status(500).json({ error: errText(err) });
    }
  });
}
