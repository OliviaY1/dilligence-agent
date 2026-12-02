import { Link } from "@tanstack/react-router";
import { ArrowUpRight, Lightbulb } from "lucide-react";
import { expertOf } from "@/components/research";
import { scorecardRows } from "@/components/scorecard";
import { Card, SectionTitle } from "@/components/ui-kit";
import { chartSvg } from "@/lib/chart";
import { allInterviews } from "@/lib/mock-service";
import { assessmentChart, evidenceChart } from "@/lib/report";
import type { DiligenceProject } from "@/lib/types";

/** The report's charts on the Findings page (same SVG as the exported PDF). */
export function EvidenceCharts({ project }: { project: DiligenceProject }) {
  const rows = scorecardRows(project);
  // chartSvg escapes every label and only writes numbers, so the markup is safe to inject.
  if (!rows.length) return null;
  const svgs = [chartSvg(assessmentChart(rows)), chartSvg(evidenceChart(rows))];
  return (
    <section>
      <SectionTitle
        title="Evidence at a glance"
        description="Hover a bar for its count. The same charts go into the exported report."
      />
      <Card className="grid gap-6 p-5 lg:grid-cols-2">
        {svgs.map((svg, i) => (
          <div key={i} dangerouslySetInnerHTML={{ __html: svg }} />
        ))}
      </Card>
    </section>
  );
}

/** Claims interviewees made that the thesis does not cover, each with its verbatim quotes. */
export function NewClaims({ project }: { project: DiligenceProject }) {
  const claims = project.thesisValidation?.newClaims ?? [];
  const ivs = allInterviews(project);
  const who = (interviewId: string) => {
    const iv = ivs.find((i) => i.id === interviewId);
    const e = iv ? expertOf(project, iv.expertId) : undefined;
    return { name: e?.name || "Interviewee", role: e?.title ?? "" };
  };
  return (
    <section>
      <SectionTitle
        title="New claims from interviews"
        description="Things interviewees said that matter for the deal but are not in the thesis. Each comes with the exact quote."
      />
      <Card className="divide-y text-sm">
        {claims.length ? (
          claims.map((c, i) => (
            <div key={i} className="flex gap-3 px-4 py-3">
              <Lightbulb className="mt-0.5 size-4 shrink-0 text-warning" />
              <div className="min-w-0 space-y-2">
                <div>
                  <p className="font-medium">{c.claim}</p>
                  {c.why && <p className="text-muted-foreground">{c.why}</p>}
                </div>
                {c.evidence.map((e, k) => {
                  const w = who(e.interviewId);
                  return (
                    <div key={k} className="border-l-2 border-primary/60 pl-3">
                      <p>&ldquo;{e.quote}&rdquo;</p>
                      <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                        <span>
                          <span className="font-medium text-foreground">{w.name}</span>
                          {w.role && <> · {w.role}</>}
                        </span>
                        <Link
                          to="/projects/$projectId/live"
                          params={{ projectId: project.id }}
                          search={{ interview: e.interviewId, turn: e.turnId }}
                          className="flex items-center gap-0.5 font-medium text-primary hover:underline"
                        >
                          Transcript <ArrowUpRight className="size-3" />
                        </Link>
                      </p>
                    </div>
                  );
                })}
              </div>
            </div>
          ))
        ) : (
          <p className="px-4 py-3 text-muted-foreground">
            {project.thesisValidation?.newClaims
              ? "Interviewees have not raised anything outside the thesis."
              : "Refresh the scorecard to check the interviews for new claims."}
          </p>
        )}
      </Card>
    </section>
  );
}
