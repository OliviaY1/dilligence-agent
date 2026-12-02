import { describe, expect, it } from "vitest";
import { inventedContent, parseValidation } from "./validation";

describe("inventedContent (report adjust check)", () => {
  const before = "Text.\n\n> “Visits held steady.”\n\n```chart\ntitle: X\nseries: For\nH1 | 1\n```\n";
  it("allows cutting and rephrasing", () => {
    expect(inventedContent(before, "Shorter.\n\n> “visits held steady”\n")).toEqual([]);
  });
  it("flags a new quote or a changed chart", () => {
    expect(inventedContent(before, "> “Revenue doubled.”\n\n```chart\ntitle: X\nseries: For\nH1 | 9\n```")).toEqual([
      "quote “Revenue doubled.”",
      "a changed chart",
    ]);
  });
});

const hyps = [{ id: "h1", title: "Demand" }, { id: "h2", title: "Pricing" }];
const ivs = [
  {
    id: "iv-1",
    transcript: [
      { id: "t1", speaker: "interviewer" as const, text: "How often do you visit?" },
      { id: "t2", speaker: "interviewee" as const, text: "Every month, more than before. Parking is a nightmare though." },
    ],
  },
];

describe("parseValidation", () => {
  const reply = {
    overall: {
      verdict: "Partially supported",
      summary: [
        { text: "Demand looks solid.", cites: ["h1"] },
        { text: "The market is booming.", cites: [] },
      ],
    },
    hypotheses: [
      {
        id: "h1",
        assessment: "Supported",
        confidence: "high",
        evidence: [
          { id: "e1", interview_id: "iv-1", quote: "Every month, more than before.", stance: "support" },
          { id: "e2", interview_id: "iv-1", quote: "I go every single day.", stance: "support" },
        ],
        rationale: [
          { text: "The client visits monthly.", cites: ["e1"] },
          { text: "Visits are daily.", cites: ["e2"] },
          { text: "Competitors are weak.", cites: [] },
        ],
      },
      { id: "h2", assessment: "Supported", confidence: "high", evidence: [], rationale: [{ text: "Prices can rise.", cites: [] }] },
    ],
    gaps: [],
    new_claims: [
      { claim: "Parking limits visits", why: "Could cap growth.", evidence: [{ interview_id: "iv-1", quote: "Parking is a nightmare though." }] },
      { claim: "Invented", why: "", evidence: [{ interview_id: "iv-1", quote: "Nobody said this." }] },
    ],
  };
  const out = parseValidation(JSON.stringify(reply), hyps, ivs);

  it("keeps only sentences that cite a verified quote", () => {
    expect(out.hypotheses[0]).toMatchObject({
      assessment: "Supported",
      rationale: "The client visits monthly.",
      sentences: [{ text: "The client visits monthly.", sources: ["Every month, more than before."] }],
      evidence: [{ turnId: "t2", quote: "Every month, more than before." }],
    });
    expect(out.overall).toMatchObject({ summary: "Demand looks solid.", sentences: [{ sources: ["h1"] }] });
  });

  it("never lets a claim with no verified quote be assessed", () => {
    expect(out.hypotheses[1]).toMatchObject({ assessment: "Insufficient Evidence", confidence: "low", sentences: [] });
  });

  it("keeps new claims only with a verbatim quote", () => {
    expect(out.newClaims).toEqual([
      { claim: "Parking limits visits", why: "Could cap growth.", evidence: [{ interviewId: "iv-1", turnId: "t2", quote: "Parking is a nightmare though." }] },
    ]);
  });

  it("counts what was dropped", () => {
    // Quotes: e2 and the invented new-claim quote. Sentences: "Visits are daily.", "Competitors are weak.", "Prices can rise.", "The market is booming."
    expect(out.droppedQuotes).toBe(2);
    expect(out.droppedSentences).toBe(4);
  });
});
