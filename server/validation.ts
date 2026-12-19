import Anthropic from "@anthropic-ai/sdk";
import { recordUsage } from "./usage";
import type { Express } from "express";
import { requireUser } from "./auth";

/**
 * Investment thesis validation with Claude (MODEL below).
 *
 *   POST /api/thesis-validation
 *     { company, thesis, hypotheses: [{ id, title, description, evidence }],
 *       interviews: [{ id, name, title, description, audience, status,
 *                      transcript: [{ speaker: "interviewer" | "interviewee", text }] }] }
 *   -> { model, overall: { verdict, summary },
 *        hypotheses: [{ id, assessment, confidence, rationale,
 *                       evidence: [{ interviewId, turnId, quote, stance }] }],
 *        gaps: [{ hypothesisId, gap, nextStep, priority }],
 *        droppedQuotes, ms }
 *
 * The key comes from ANTHROPIC_API_KEY in .env (never sent to the browser).
 *
 * Quotes are checked: any quote that does not appear in that interview's own
 * interviewee turns is dropped and counted in `droppedQuotes`, so the page
 * never shows invented evidence.
 */


const SYSTEM = `You are a senior private equity diligence analyst. You test an investment thesis against primary research: short phone interviews (about one minute each) with customers and industry experts.

For each hypothesis, decide from the interview evidence alone:
- "Supported": interviewees give concrete statements that back it, and nothing material contradicts it.
- "Contradicted": the evidence points against it.
- "Mixed Evidence": credible statements on both sides.
- "Insufficient Evidence": not discussed, only vague remarks, or a single anecdote that cannot carry the hypothesis.

Rules:
- Use only what interviewees said. Do not use outside knowledge about the company or market, and do not treat the interviewer's questions as evidence.
- Calls are short, so be conservative. A lone customer's opinion is weak evidence; an expert's specific, first-hand statement is stronger. Say so in the rationale.
- Quote interviewees VERBATIM: copy exact words from an interviewee turn of the cited interview (at most 25 words). Never paraphrase inside a quote. Give each quote an id ("e1", "e2", … within the hypothesis).
- confidence is "high", "medium" or "low" and reflects how much evidence there is and how good it is.
- rationale: at most 2 short, plain sentences. EVERY sentence must cite the ids of the quotes it rests on. Write nothing you cannot cite: a sentence without a citation is deleted before anyone reads it. Less is more.
- A hypothesis with no quotes is "Insufficient Evidence" with an empty rationale.
- overall.verdict is one of "Supported", "Partially supported", "Not supported", "Insufficient evidence"; overall.summary is at most 2 sentences on the thesis as a whole, each citing the hypothesis ids it rests on.

Then list new claims: up to 4 things interviewees stated that matter for the investment decision but that NO hypothesis covers (a new risk, driver or fact). Each needs at least one verbatim quote. Do not restate a hypothesis; return [] if there are none.

Then list the research gaps: what this research has NOT yet established, consistent with your assessments above. Look for hypotheses with no or thin evidence, claims resting on a single interviewee or only on customers, contradictions between interviewees, and planned questions that went unanswered (the interviewer asked but got no real answer, or the call ended first). For each gap give:
- hypothesis_id: the hypothesis it concerns, or null if it is about the thesis overall;
- gap: one sentence on what is missing and why it matters for the investment decision;
- next_step: one concrete action — who to talk to next (type of customer or expert) and the question to ask, or the data to request;
- priority: "high" if the thesis cannot be relied on without it, "medium", or "low".
List at most 6 gaps, highest priority first. Do not invent gaps that the evidence already closes.

Reply with JSON only, exactly this shape:
{"overall":{"verdict":"...","summary":[{"text":"...","cites":["h1"]}]},"hypotheses":[{"id":"...","assessment":"...","confidence":"...","evidence":[{"id":"e1","interview_id":"...","quote":"...","stance":"support|contradict|neutral"}],"rationale":[{"text":"...","cites":["e1"]}]}],"gaps":[{"hypothesis_id":"...","gap":"...","next_step":"...","priority":"high|medium|low"}],"new_claims":[{"claim":"...","why":"...","evidence":[{"interview_id":"...","quote":"..."}]}]}
Include every hypothesis id you were given, in the same order.`;

interface Turn {
  id?: string;
  speaker: "interviewer" | "interviewee";
  text: string;
}
interface InterviewIn {
  id: string;
  /** The interview's question list: "asked" (said by the interviewer), "not asked", "removed". */
  questions?: Array<{ text: string; status: string }>;
  name?: string;
  title?: string;
  description?: string;
  audience?: string;
  status?: string;
  transcript?: Turn[];
}
interface HypothesisIn {
  id: string;
  title?: string;
  description?: string;
  evidence?: string;
}

const ASSESSMENTS = ["Supported", "Contradicted", "Mixed Evidence", "Insufficient Evidence"] as const;
const VERDICTS = ["Supported", "Partially supported", "Not supported", "Insufficient evidence"] as const;

/** Every analysis call uses this model; a refusal falls back server-side (see chatJson). */
export const MODEL = "claude-opus-5-5";

let client: Anthropic | null = null;

/** One Messages API call whose reply must be a JSON object: the JSON text, and the model that answered. Its cost is recorded for `projectId`. */
export async function chatJson(
  system: string,
  user: string,
  { projectId, source }: { projectId?: string; source: string },
): Promise<{ raw: string; model: string }> {
  // Created on first use, after dotenv has loaded ANTHROPIC_API_KEY.
  client ??= new Anthropic();
  const msg = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 16000,
    output_config: { effort: "high" },
    // A policy decline is retried on a fallback model inside the same call.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system,
    messages: [{ role: "user", content: user }],
  });
  await recordUsage(projectId, [
    { source, model: msg.model, inputTokens: msg.usage.input_tokens, outputTokens: msg.usage.output_tokens },
  ]);
  if (msg.stop_reason === "max_tokens") {
    throw new Error(`${msg.model} hit the output token limit before finishing its reply.`);
  }
  if (msg.stop_reason === "refusal") throw new Error(`${msg.model} declined to answer this request.`);
  const text = msg.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
  // shortcut: takes the outermost {...} in case the reply adds a code fence or prose; move to
  // output_config.format JSON schemas if replies still fail to parse.
  const raw = text.match(/\{[\s\S]*\}/)?.[0];
  if (!raw) throw new Error(`${msg.model} returned no JSON: ${text.slice(0, 500)}`);
  return { raw, model: msg.model };
}

/** The non-empty strings of a JSON value that should be a string array. */
export const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "") : [];

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[^a-z0-9' ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

function buildUserMessage(company: string, thesis: string, hyps: HypothesisIn[], ivs: InterviewIn[]): string {
  const hypText = hyps
    .map(
      (h) =>
        `- ${h.id}: ${h.title ?? ""}${h.description ? ` — ${h.description}` : ""}${
          h.evidence ? ` (evidence that would count: ${h.evidence})` : ""
        }`,
    )
    .join("\n");
  return `Company: ${company}\n\nInvestment thesis:\n${thesis || "(not given)"}\n\nHypotheses:\n${hypText}\n\nInterviews:\n\n${formatInterviews(ivs)}`;
}

/**
 * Every question the interviewer actually put to someone, de-duplicated: the
 * "asked" planned questions plus the interviewer's own lines in the transcripts.
 */
export function alreadyAsked(ivs: InterviewIn[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (q: string) => {
    const key = norm(q);
    if (key && !seen.has(key)) {
      seen.add(key);
      out.push(q.trim());
    }
  };
  for (const iv of ivs) {
    for (const q of iv.questions ?? []) if (q.status === "asked") add(q.text);
    for (const t of iv.transcript ?? []) if (t.speaker === "interviewer" && t.text.includes("?")) add(t.text);
  }
  return out;
}

/** The interviews as readable text: who, their questions, and the transcript. */
export function formatInterviews(ivs: InterviewIn[]): string {
  return ivs
    .map((iv) => {
      const who = [iv.name, iv.title, iv.audience].filter(Boolean).join(", ");
      const lines = (iv.transcript ?? [])
        .map((t) => `${t.speaker === "interviewer" ? "Interviewer" : "Interviewee"}: ${t.text}`)
        .join("\n");
      const qs = iv.questions ?? [];
      const listed = (status: string) =>
        qs.filter((q) => q.status === status).map((q) => `  - ${q.text}`).join("\n") || "  (none)";
      const questionBlock = qs.length
        ? `Planned questions asked:\n${listed("asked")}\nPlanned questions not reached:\n${listed("not asked")}\nQuestions dropped during the call:\n${listed("removed")}\n`
        : "";
      return `### Interview ${iv.id} — ${who}\nAbout the interviewee: ${iv.description ?? ""}\nStatus: ${
        iv.status ?? ""
      }\n${questionBlock}Transcript:\n${lines || "(no transcript)"}`;
    })
    .join("\n\n");
}

export interface ValidationBody {
  projectId?: string;
  company?: string;
  thesis?: string;
  hypotheses?: HypothesisIn[];
  interviews?: InterviewIn[];
}

/** Claude's validation of a thesis against its interviews; throws on failure. Also run after every call (server/projects.ts). */
export async function validateThesis(body: ValidationBody) {
  const hyps = Array.isArray(body.hypotheses) ? body.hypotheses : [];
  const ivs = Array.isArray(body.interviews) ? body.interviews : [];
  if (!hyps.length) throw new Error("No hypotheses to validate.");
  const startedAt = Date.now();
  const user = buildUserMessage(String(body.company ?? ""), String(body.thesis ?? ""), hyps, ivs);
  const out = await chatJson(SYSTEM, user, { projectId: body.projectId, source: "Thesis validation" });
  return { ...parseValidation(out.raw, hyps, ivs), model: out.model, ms: Date.now() - startedAt };
}

type Cited = Array<{ text?: unknown; cites?: unknown }>;

/** Rationale sentences that cite at least one known source; the rest are counted as dropped. */
function sourced(v: unknown, resolve: (cite: string) => string | undefined) {
  let dropped = 0;
  const sentences = (Array.isArray(v) ? (v as Cited) : typeof v === "string" && v.trim() ? [{ text: v }] : []).flatMap((s) => {
    const text = typeof s?.text === "string" ? s.text.trim() : "";
    const sources = [...new Set(strings(s?.cites).flatMap((c) => resolve(c) ?? []))];
    if (!text) return [];
    if (!sources.length) {
      dropped++;
      return [];
    }
    return [{ text, sources }];
  });
  return { sentences, dropped };
}

/**
 * Claude's reply, checked: quotes must be verbatim from that interview's interviewee
 * turns, and every rationale or summary sentence must cite a quote (or claim) that
 * survived. Anything that fails is dropped and counted, never shown.
 */
export function parseValidation(raw: string, hyps: HypothesisIn[], ivs: InterviewIn[]) {
  const parsed = JSON.parse(raw) as {
    overall?: { verdict?: string; summary?: unknown };
    hypotheses?: Array<{
      id?: string;
      assessment?: string;
      confidence?: string;
      rationale?: unknown;
      evidence?: Array<{ id?: string; interview_id?: string; quote?: string; stance?: string }>;
    }>;
    gaps?: Array<{ hypothesis_id?: string | null; gap?: string; next_step?: string; priority?: string }>;
    new_claims?: Array<{ claim?: string; why?: string; evidence?: Array<{ interview_id?: string; quote?: string }> }>;
  };

  // Interviewee turns per interview, for checking quotes and naming the sentence quoted.
  const spoken = new Map(
    ivs.map((iv) => [
      iv.id,
      (iv.transcript ?? []).filter((t) => t.speaker === "interviewee").map((t) => ({ id: t.id, words: norm(t.text) })),
    ]),
  );
  let droppedQuotes = 0;
  let droppedSentences = 0;
  /** The quote with the turn it sits in, or null (counted) when it is not verbatim in one interviewee turn. */
  const verify = (e: { interview_id?: string; quote?: string }) => {
    const interviewId = String(e.interview_id ?? "");
    const quote = String(e.quote ?? "").trim();
    const words = norm(quote);
    // A quote must sit inside one interviewee turn; one that spans two is dropped too.
    const turn = words ? spoken.get(interviewId)?.find((t) => t.words.includes(words)) : undefined;
    if (!quote || !turn) {
      droppedQuotes++;
      return null;
    }
    return { interviewId, turnId: turn.id ?? "", quote };
  };

  const byId = new Map((parsed.hypotheses ?? []).map((h) => [String(h.id ?? ""), h]));
  const hypotheses = hyps.map((h) => {
    const got = byId.get(h.id);
    const quoteOf = new Map<string, string>();
    const evidence = (got?.evidence ?? []).flatMap((e) => {
      const ok = verify(e);
      if (!ok) return [];
      if (e.id) quoteOf.set(String(e.id), ok.quote);
      const stance: "support" | "contradict" | "neutral" =
        e.stance === "support" || e.stance === "contradict" ? e.stance : "neutral";
      return [{ ...ok, stance }];
    });
    const { sentences, dropped } = sourced(got?.rationale, (c) => quoteOf.get(c));
    droppedSentences += dropped;
    // No verified quote: nothing can back an assessment, whatever Claude said.
    const assessment = evidence.length
      ? (ASSESSMENTS.find((a) => a === got?.assessment) ?? "Insufficient Evidence")
      : "Insufficient Evidence";
    const rationale = sentences.length
      ? sentences.map((s) => s.text).join(" ")
      : evidence.length
        ? `${evidence.length} ${evidence.length === 1 ? "quote bears" : "quotes bear"} on this claim; see below.`
        : "No interviewee statement in the completed interviews addresses this claim.";
    return {
      id: h.id,
      assessment,
      confidence: evidence.length && (got?.confidence === "high" || got?.confidence === "medium") ? got.confidence : "low",
      rationale,
      sentences,
      evidence,
    };
  });
  const verdict = VERDICTS.find((v) => v === parsed.overall?.verdict) ?? "Insufficient evidence";
  const knownIds = new Set(hyps.map((h) => h.id));
  const summary = sourced(parsed.overall?.summary, (c) => (knownIds.has(c) ? c : undefined));
  droppedSentences += summary.dropped;
  const newClaims = (parsed.new_claims ?? [])
    .flatMap((c) => {
      const claim = String(c.claim ?? "").trim();
      const evidence = (c.evidence ?? []).flatMap((e) => verify(e) ?? []);
      return claim && evidence.length ? [{ claim, why: String(c.why ?? "").trim(), evidence }] : [];
    })
    .slice(0, 4);
  const gaps = (parsed.gaps ?? [])
    .filter((g) => typeof g.gap === "string" && g.gap.trim())
    .slice(0, 6)
    .map((g) => ({
      hypothesisId: g.hypothesis_id && knownIds.has(g.hypothesis_id) ? g.hypothesis_id : null,
      gap: String(g.gap).trim(),
      nextStep: String(g.next_step ?? "").trim(),
      priority: g.priority === "high" || g.priority === "medium" ? g.priority : "low",
    }));
  return {
    overall: { verdict, summary: summary.sentences.map((s) => s.text).join(" "), sentences: summary.sentences },
    hypotheses,
    gaps,
    newClaims,
    droppedQuotes,
    droppedSentences,
  };
}

export function registerValidationRoute(app: Express): void {
  app.post("/api/thesis-validation", requireUser, async (req, res) => {
    if (!process.env.ANTHROPIC_API_KEY?.trim()) return res.status(500).json({ error: "No ANTHROPIC_API_KEY in .env." });
    const body = (req.body ?? {}) as ValidationBody;
    if (!Array.isArray(body.hypotheses) || !body.hypotheses.length) {
      return res.status(400).json({ error: "No hypotheses to validate." });
    }
    const startedAt = Date.now();
    try {
      return res.json(await validateThesis(body));
    } catch (err) {
      console.error("thesis validation error:", err);
      return res.status(502).json({
        error: err instanceof Error ? err.message : String(err),
        model: MODEL,
        ms: Date.now() - startedAt,
      });
    }
  });
}

// --- Adjust the findings report on request ------------------------------------

const ADJUST_SYSTEM = `You edit a private equity diligence findings report written in Markdown, following the team's instruction (e.g. shorter, for a different reader, reordered).

Rules — the report's reliability depends on them:
- Add NO new facts, numbers, names, claims or quotes. You may cut, reorder, merge, shorten and rephrase what is there.
- Keep every quote you keep verbatim, inside its “curly quotes”, with its attribution.
- Keep citation markers like [1, 2] or (H1, H3) attached to the sentence they belong to; drop a sentence rather than its markers.
- Keep \`\`\`chart blocks exactly as they are, or remove them whole.
- Keep it valid Markdown.

Reply with JSON only: {"markdown":"..."}`;

const quotesIn = (md: string) => [...md.matchAll(/“([^”]+)”/g)].map((m) => m[1]!);
const chartsIn = (md: string) => [...md.matchAll(/```chart\n[\s\S]*?```/g)].map((m) => m[0]);

/** What an adjusted report added that the original did not have: quotes and charts. Empty = safe. */
export function inventedContent(before: string, after: string): string[] {
  const had = norm(before);
  const charts = new Set(chartsIn(before));
  return [
    ...quotesIn(after).filter((q) => !had.includes(norm(q))).map((q) => `quote “${q}”`),
    ...chartsIn(after).filter((c) => !charts.has(c)).map(() => "a changed chart"),
  ];
}

/**
 * POST /api/report-adjust { projectId, markdown, instruction } -> { markdown, model }
 * Refused (422) when the rewrite has a quote or chart the original did not.
 */
export function registerReportAdjustRoute(app: Express): void {
  app.post("/api/report-adjust", requireUser, async (req, res) => {
    if (!process.env.ANTHROPIC_API_KEY?.trim()) return res.status(500).json({ error: "No ANTHROPIC_API_KEY in .env." });
    const { projectId, markdown, instruction } = (req.body ?? {}) as Record<string, unknown>;
    if (typeof markdown !== "string" || !markdown.trim() || typeof instruction !== "string" || !instruction.trim()) {
      return res.status(400).json({ error: "Send the report and an instruction." });
    }
    try {
      const out = await chatJson(ADJUST_SYSTEM, `Instruction: ${instruction.trim()}\n\nReport:\n\n${markdown}`, {
        projectId: typeof projectId === "string" ? projectId : undefined,
        source: "Report adjust",
      });
      const adjusted = (JSON.parse(out.raw) as { markdown?: unknown }).markdown;
      if (typeof adjusted !== "string" || !adjusted.trim()) throw new Error("No report in the reply.");
      const invented = inventedContent(markdown, adjusted);
      if (invented.length) {
        return res.status(422).json({
          error: `The rewrite added content that is not in the report (${invented.slice(0, 3).join("; ")}), so it was not applied. Try again or rephrase the instruction.`,
        });
      }
      return res.json({ markdown: adjusted.trim() + "\n", model: out.model });
    } catch (err) {
      console.error("report adjust error:", err);
      return res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });
}

// --- Next research round, also by Claude ---------------------------------------

const NEXT_ROUND_SYSTEM = `You are a senior private equity diligence analyst planning the next round of short phone interviews (about one minute each) to test an investment thesis. You get the thesis, its hypotheses with the latest assessment of each from the completed interviews, the open research gaps, the interview transcripts so far, and the consultant's contact list.

Plan the next round:
1. Hypotheses: choose up to 3 that most need evidence (not "Supported"; high-priority gaps first). For each, write a sharper hypothesis to test next:
   - based_on: the id of the original hypothesis
   - title: under 8 words
   - description: one sentence starting "We believe" that states what must be true
   - why: one sentence on the gap or the evidence so far that makes it worth testing
2. People: propose 2 or 3 people to interview, the ones best placed to answer first-hand.
   - Reuse a contact when one genuinely fits (give its contact_id). Re-interview someone only if a follow-up with them is the best way to close a gap.
   - Otherwise describe a new person to recruit (contact_id null): name is a role label such as "GTA clinic owner" (never invent a real person's name), title is their role, description is their background in one sentence.
   - audience: "customer" (buys or uses the services) or "expert" (industry, operator, adviser).
   - reason: one sentence on why this person; objectives: one sentence.
   - tests: the new hypotheses they will test, as "n1", "n2", "n3" in the order you listed them.
   - questions: 3 for a customer, 4 for an expert, in the order to ask them. Each under 15 words, open-ended (not yes/no), spoken English, everyday words for customers. Build on what interviewees already said; never repeat a question already asked in the transcripts.

Reply with JSON only, exactly this shape:
{"hypotheses":[{"based_on":"...","title":"...","description":"...","why":"..."}],"people":[{"contact_id":"..."|null,"name":"...","title":"...","description":"...","audience":"customer"|"expert","reason":"...","objectives":"...","tests":["n1"],"questions":["..."]}]}`;

interface ContactIn {
  id: string;
  name?: string;
  title?: string;
  description?: string;
  interviewed?: boolean;
}

/**
 * POST /api/next-round
 *   { company, thesis, round, hypotheses: [{ id, title, description, assessment, rationale }],
 *     gaps: [{ hypothesisId, gap, nextStep, priority }],
 *     interviews: (as for /api/thesis-validation), contacts: [{ id, name, title, description, interviewed }] }
 *   -> { model, hypotheses: [{ basedOn, title, description, why }],
 *        people: [{ contactId | null, name, title, description, audience, reason, objectives, tests: number[], questions }], ms }
 */
export function registerNextRoundRoute(app: Express): void {
  app.post("/api/next-round", requireUser, async (req, res) => {
    if (!process.env.ANTHROPIC_API_KEY?.trim()) return res.status(500).json({ error: "No ANTHROPIC_API_KEY in .env." });
    const body = (req.body ?? {}) as {
      projectId?: string;
      company?: string;
      thesis?: string;
      round?: number;
      hypotheses?: Array<HypothesisIn & { assessment?: string; rationale?: string }>;
      gaps?: Array<{ hypothesisId?: string | null; gap?: string; nextStep?: string; priority?: string }>;
      interviews?: InterviewIn[];
      contacts?: ContactIn[];
    };
    const hyps = Array.isArray(body.hypotheses) ? body.hypotheses : [];
    const contacts = Array.isArray(body.contacts) ? body.contacts : [];
    const ivs = Array.isArray(body.interviews) ? body.interviews : [];
    const gaps = Array.isArray(body.gaps) ? body.gaps : [];

    const user = [
      `Company: ${String(body.company ?? "")}`,
      `Next round: ${Number(body.round ?? 2)}`,
      `Investment thesis:\n${String(body.thesis ?? "") || "(not given)"}`,
      `Hypotheses and their latest assessment:\n${hyps
        .map(
          (h) =>
            `- ${h.id}: ${h.title ?? ""}${h.description ? ` — ${h.description}` : ""}\n  Assessment: ${
              h.assessment ?? "not assessed"
            }. ${h.rationale ?? ""}`,
        )
        .join("\n")}`,
      `Research gaps:\n${
        gaps.map((g) => `- [${g.priority ?? ""}] ${g.hypothesisId ?? "overall"}: ${g.gap ?? ""} Next step: ${g.nextStep ?? ""}`).join("\n") ||
        "(none)"
      }`,
      `Contacts:\n${
        contacts
          .map(
            (c) =>
              `- ${c.id}: ${c.name ?? ""}, ${c.title ?? ""} — ${c.description ?? ""}${c.interviewed ? " (already interviewed)" : ""}`,
          )
          .join("\n") || "(none)"
      }`,
      `Questions already asked in earlier interviews (do not repeat these; build on the answers):\n${
        alreadyAsked(ivs).map((q) => `- ${q}`).join("\n") || "(none)"
      }`,
      `Interviews so far (who, their question list, and the full transcript with every question and answer):\n\n${
        formatInterviews(ivs) || "(none)"
      }`,
    ].join("\n\n");

    const startedAt = Date.now();
    let model = MODEL;
    try {
      const out = await chatJson(NEXT_ROUND_SYSTEM, user, { projectId: body.projectId, source: "Next round plan" });
      const raw = out.raw;
      model = out.model;
      const parsed = JSON.parse(raw) as {
        hypotheses?: Array<{ based_on?: string; title?: string; description?: string; why?: string }>;
        people?: Array<{
          contact_id?: string | null;
          name?: string;
          title?: string;
          description?: string;
          audience?: string;
          reason?: string;
          objectives?: string;
          tests?: unknown;
          questions?: unknown;
        }>;
      };
      const known = new Set(hyps.map((h) => h.id));
      const newHyps = (parsed.hypotheses ?? [])
        .filter((h) => typeof h.title === "string" && h.title.trim())
        .slice(0, 3)
        .map((h) => ({
          basedOn: h.based_on && known.has(h.based_on) ? h.based_on : null,
          title: String(h.title).trim(),
          description: String(h.description ?? "").trim(),
          why: String(h.why ?? "").trim(),
        }));
      const contactIds = new Set(contacts.map((c) => c.id));
      const people = (parsed.people ?? [])
        .map((p) => ({
          contactId: p.contact_id && contactIds.has(p.contact_id) ? p.contact_id : null,
          name: String(p.name ?? "").trim() || "Recommended interviewee",
          title: String(p.title ?? "").trim(),
          description: String(p.description ?? "").trim(),
          audience: p.audience === "customer" ? "customer" : "expert",
          reason: String(p.reason ?? "").trim(),
          objectives: String(p.objectives ?? "").trim(),
          // "n1" -> 0, "n2" -> 1, … (indexes into `hypotheses`)
          tests: strings(p.tests)
            .map((t) => Number(t.replace(/\D/g, "")) - 1)
            .filter((i) => i >= 0 && i < newHyps.length),
          questions: strings(p.questions).map((q) => q.trim()),
        }))
        .filter((p) => p.questions.length > 0)
        .slice(0, 3);
      if (!newHyps.length && !people.length) throw new Error(`Nothing usable in the reply: ${raw.slice(0, 500)}`);
      return res.json({ model, hypotheses: newHyps, people, ms: Date.now() - startedAt });
    } catch (err) {
      console.error("next round error:", err);
      return res.status(502).json({ error: err instanceof Error ? err.message : String(err), model });
    }
  });
}

// --- Initial questions: Claude writes the opening questions per person --------

const INITIAL_SYSTEM = [
  "You design the opening questions for a short phone interview that a private equity firm's",
  "AI interviewer places to test an investment thesis. The call lasts about one minute and",
  "every question is spoken aloud.",
  "First decide who the person is: a customer (buys or uses the company's products or",
  "services) or an industry expert (former employee, competitor, supplier, consultant,",
  "analyst).",
  "Then write the questions in the order to ask them: 3 for a customer, 4 for an expert.",
  "Each one tests the thesis from this person's vantage point and is something they can",
  "actually answer; under 15 words; one idea; open-ended, not yes/no; spoken English;",
  "everyday words for customers, industry terms are fine for experts; no greeting, no",
  "request for confidential information.",
  "Also write the interview objectives in one sentence, and list the ids of the hypotheses",
  "the questions test (only ids that were given).",
  'Reply with JSON only: {"audience":"customer"|"expert","objectives":"...",',
  '"hypothesis_ids":["..."],"questions":["..."]}',
].join(" ");

/**
 * POST /api/initial-questions
 *   { company, thesis, person: { name, title, description, source },
 *     hypotheses?: [{ id, title, description }] }
 *   -> { audience, objectives, hypothesisIds, questions, raw, prompt, ms }
 */
export function registerInitialQuestionsRoute(app: Express): void {
  app.post("/api/initial-questions", requireUser, async (req, res) => {
    if (!process.env.ANTHROPIC_API_KEY?.trim()) return res.status(500).json({ error: "No ANTHROPIC_API_KEY in .env." });
    const { projectId, company = "", thesis = "", person = {}, hypotheses = [] } = req.body ?? {};
    const p = person as { name?: string; title?: string; description?: string; source?: string };
    const hyps = Array.isArray(hypotheses)
      ? (hypotheses as Array<{ id?: string; title?: string; description?: string }>)
      : [];
    const user = [
      `Company: ${String(company)}`,
      `Investment thesis: ${String(thesis) || "(not given)"}`,
      hyps.length
        ? `Hypotheses:\n${hyps.map((h) => `- ${h.id}: ${h.title}${h.description ? ` — ${h.description}` : ""}`).join("\n")}`
        : "",
      [
        "Person to call:",
        `- Name: ${p.name ?? ""}`,
        `- Title: ${p.title ?? ""}`,
        `- Source: ${p.source ?? ""}`,
        `- Description: ${p.description ?? ""}`,
      ].join("\n"),
    ]
      .filter(Boolean)
      .join("\n\n");
    const startedAt = Date.now();
    let model = MODEL;
    try {
      const out = await chatJson(INITIAL_SYSTEM, user, { projectId: String(projectId ?? ""), source: "Interview questions" });
      const raw = out.raw;
      model = out.model;
      const parsed = JSON.parse(raw) as {
        audience?: unknown;
        objectives?: unknown;
        hypothesis_ids?: unknown;
        questions?: unknown;
      };
      const questions = strings(parsed.questions).map((q) => q.trim());
      if (!questions.length) throw new Error(`No questions in the reply: ${raw}`);
      return res.json({
        audience: parsed.audience === "customer" ? "customer" : "expert",
        objectives: typeof parsed.objectives === "string" ? parsed.objectives : "",
        hypothesisIds: strings(parsed.hypothesis_ids),
        questions,
        raw,
        prompt: { model, system: INITIAL_SYSTEM, user },
        ms: Date.now() - startedAt,
      });
    } catch (err) {
      console.error("initial questions error:", err);
      return res.status(502).json({
        error: err instanceof Error ? err.message : String(err),
        prompt: { model, system: INITIAL_SYSTEM, user },
        ms: Date.now() - startedAt,
      });
    }
  });
}
