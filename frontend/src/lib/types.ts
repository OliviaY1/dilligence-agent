export type ProjectStatus =
  "Draft" | "Planning" | "Ready for Interviews" | "In Progress" | "Completed";

export type ExpertSource = "GLG" | "AlphaSights" | "Third Bridge" | "Custom";

export interface Expert {
  id: string;
  name: string;
  title: string;
  phone: string;
  description: string;
  source: ExpertSource;
  /** Set for contacts imported from a CRM. */
  crmId?: string;
}

export interface ExpertNetwork {
  id: Exclude<ExpertSource, "Custom">;
  name: string;
  description: string;
  connected: boolean;
}

export interface InvestmentHypothesis {
  id: string;
  title: string;
  description: string;
  evidence: string;
  /** e.g. "New" or "Refined from H3" for hypotheses proposed after a research round. */
  origin?: string;
  /** Research round in which the hypothesis was introduced (1 for the original thesis). */
  round?: number;
}

export interface PlanQuestion {
  id: string;
  text: string;
}

export interface PlanExpert {
  expertId: string;
  reason: string;
  hypothesisIds: string[];
  objectives: string;
  questions: PlanQuestion[];
  /** Who the person is, as Claude judged it; picks the live call's question style. */
  audience?: "customer" | "expert";
  /** Where the questions came from: Claude, or the built-in template (with why). */
  questionSource?: "claude" | "template";
  questionNote?: string;
}

export interface ResearchPlan {
  hypotheses: InvestmentHypothesis[];
  experts: PlanExpert[];
  approved: boolean;
  /** The team's own notepad for this round's plan. */
  notes?: string;
}

export interface ResearchRound {
  plan: ResearchPlan;
  interviews: Interview[];
}

export type InterviewStatus = "Not Started" | "In Progress" | "Paused" | "Completed";

/** Interview.topic of one whose transcript the consultant uploaded instead of running the call. */
export const UPLOADED_TOPIC = "Uploaded transcript";

export interface InterviewQuestion {
  id: string;
  text: string;
  status: "pending" | "current" | "answered";
  added?: boolean;
  /** Dropped during a live call (Claude decided it no longer fits); kept for the record. */
  removed?: boolean;
}

export interface TranscriptTurn {
  id: string;
  speaker: "ai" | "expert";
  text: string;
  time: string;
}

export interface Interview {
  id: string;
  expertId: string;
  status: InterviewStatus;
  topic: string;
  questions: InterviewQuestion[];
  transcript: TranscriptTurn[];
  /** A real voice call (Higgs Realtime) is running; the demo simulation leaves it alone. */
  live?: boolean;
  /** The backend interview session the interviewee's link points at. */
  sessionId?: string;
}

/** Claude's validation of the investment thesis against completed interviews. */
export interface ThesisValidationResult {
  at: string;
  model: string;
  /** What it was computed from (thesis, hypotheses, completed transcripts); a change re-runs it. */
  inputKey: string;
  interviewCount: number;
  /** sentences: the summary split into sentences, each with the claim ids it rests on. */
  overall: { verdict: string; summary: string; sentences?: SourcedSentence[] };
  hypotheses: Array<{
    id: string;
    assessment: "Supported" | "Contradicted" | "Mixed Evidence" | "Insufficient Evidence";
    confidence: "high" | "medium" | "low";
    rationale: string;
    /** The rationale, sentence by sentence, each with the quotes (below) it rests on. */
    sentences?: SourcedSentence[];
    /** turnId: the transcript turn quoted (missing on results saved before it existed). */
    evidence: Array<{
      interviewId: string;
      turnId?: string;
      quote: string;
      stance: "support" | "contradict" | "neutral";
    }>;
  }>;
  /** What the research has not established yet, with a next step for each. */
  gaps: Array<{
    hypothesisId: string | null;
    gap: string;
    nextStep: string;
    priority: "high" | "medium" | "low";
  }>;
  /** Quotes Claude returned that were not in the transcripts, so were left out. */
  droppedQuotes: number;
  /** Sentences Claude wrote that cited no verified quote (or claim), so were left out. */
  droppedSentences?: number;
  /** Claims interviewees made that the thesis does not cover, each with verified quotes. */
  newClaims?: NewClaim[];
}

/** One AI-written sentence and what it rests on: verbatim quotes, or claim ids for the overall summary. */
export interface SourcedSentence {
  text: string;
  sources: string[];
}

/** Something interviewees said that the thesis does not claim, and the quotes it comes from. */
export interface NewClaim {
  claim: string;
  /** Why it matters for the investment decision. */
  why: string;
  evidence: Array<{ interviewId: string; turnId: string; quote: string }>;
}

/** Claude's proposal for the next research round, ready to become the plan. */
export interface NextRoundProposal {
  at: string;
  model: string;
  /** The thesis validation it was based on (its `at`); a newer validation re-proposes. */
  basedOn: string;
  plan: ResearchPlan;
  /** People Claude suggests recruiting, added as contacts when the round is created. */
  newExperts: Expert[];
  /** Why each new hypothesis is worth testing, by hypothesis id. */
  why: Record<string, string>;
}

/** The findings report as the team edits it before exporting (lib/report.ts). */
export interface ReportDraft {
  markdown: string;
  /** When it was generated from the findings. */
  at: string;
  /** reportBasis() of the findings it was generated from; newer findings offer a rebuild. */
  basedOn: string;
  /** The team changed it by hand, so a rebuild would discard their edits. */
  edited?: boolean;
  /** The sections it was built with (lib/report.ts REPORT_SECTIONS); unset = every section. */
  sections?: string[];
}

export interface DiligenceProject {
  id: string;
  company: string;
  thesis: string;
  /**
   * Claims as edited on the Claims page before the first plan; the plan is built
   * from them. Unset: they follow the thesis. Once a plan exists claims live in it.
   */
  draftClaims?: InvestmentHypothesis[];
  status: ProjectStatus;
  networks: ExpertNetwork[];
  experts: Expert[];
  plan?: ResearchPlan;
  interviews: Interview[];
  /** Network experts the consultant chose to include; custom experts are always included. */
  selectedExpertIds?: string[];
  /** Completed earlier research rounds; `plan` and `interviews` hold the current round. */
  pastRounds?: ResearchRound[];
  thesisValidation?: ThesisValidationResult;
  nextRound?: NextRoundProposal;
  /** The findings report draft, if one was opened for export. */
  report?: ReportDraft;
  updatedAt: string;
}
