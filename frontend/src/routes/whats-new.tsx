import { createFileRoute } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { FileText } from "lucide-react";
import { AppShell, PageBody, PageHeader } from "@/components/app-shell";
import { EvidenceCharts, NewClaims } from "@/components/insights";
import { ReportEditor } from "@/components/report-editor";
import { Scorecard } from "@/components/scorecard";
import { Button, Card } from "@/components/ui-kit";
import { demoProject } from "@/lib/demo-project";
import type { DiligenceProject } from "@/lib/types";

export const Route = createFileRoute("/whats-new")({
  head: () => ({ meta: [{ title: "What's new — Diligence Live" }] }),
  component: WhatsNewPage,
});

/**
 * The alpha release changes, on the Maple Ridge sample project, in a local copy:
 * nothing here is saved and nothing calls Claude except "Adjust" in the report.
 */
function WhatsNewPage() {
  const [project, setProject] = useState<DiligenceProject>(demoProject);
  const [reportOpen, setReportOpen] = useState(false);
  const v = {
    result: project.thesisValidation,
    stale: false,
    loading: false,
    error: "",
    run: async () => {},
    hasEvidence: true,
  };
  return (
    <AppShell>
      <PageHeader title="What's new in the alpha" />
      <PageBody>
        <div className="space-y-10">
          <p className="max-w-3xl text-sm text-muted-foreground">
            Every change below is shown on the sample project ({project.company}), using a local
            copy: nothing here is saved. The same features run on every real project&apos;s Findings
            page.
          </p>

          <Change
            n={1}
            title="AI detects claims that are not in the thesis"
            what="Thesis validation now also lists what interviewees said that matters for the deal but no claim covers. A new claim is kept only if it comes with a quote that is word for word in a transcript."
          >
            <NewClaims project={project} />
          </Change>

          <Change
            n={2}
            title="Every AI sentence is traced to evidence"
            what="Claude must cite the quotes behind each sentence. The server deletes any sentence that cites no verified quote, and a claim with no verified quote can only be “Insufficient evidence”. Rationales are at most two sentences. Open a claim card: each sentence ends in [n] links to the quotes it rests on."
          >
            <Card className="mb-3 p-4 text-sm">
              <span className="font-medium">On this sample:</span>{" "}
              {project.thesisValidation?.droppedSentences ?? 0} sentence was removed (H4’s “The call
              ended before buyers were discussed”, which cited no quote).
            </Card>
            <Scorecard project={project} v={v} />
          </Change>

          <Change
            n={3}
            title="Charts for the findings and the report"
            what="Claims by assessment and evidence by claim, drawn as SVG on the Findings page. The report carries the same charts as editable chart blocks, so they print in the PDF."
          >
            <EvidenceCharts project={project} />
          </Change>

          <Change
            n={4}
            title="Custom report formats, and adjusting with AI"
            what="Choose a format (Full findings, Executive brief, IC memo, Evidence pack) or turn sections on and off. “Adjust” asks Claude to rewrite the draft (e.g. “shorter, for an IC partner”). A rewrite that adds a quote or changes a chart is rejected, and Undo restores the previous draft. Adjust needs the backend running."
          >
            <Button onClick={() => setReportOpen(true)}>
              <FileText /> Open the report editor
            </Button>
          </Change>
        </div>
      </PageBody>
      {reportOpen && (
        <ReportEditor project={project} update={setProject} onClose={() => setReportOpen(false)} />
      )}
    </AppShell>
  );
}

function Change({
  n,
  title,
  what,
  children,
}: {
  n: number;
  title: string;
  what: string;
  children: ReactNode;
}) {
  return (
    <section className="space-y-4">
      <div className="max-w-3xl">
        <p className="eyebrow">Change {n}</p>
        <h2 className="mt-1 text-lg font-semibold tracking-[-0.01em]">{title}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{what}</p>
      </div>
      {children}
    </section>
  );
}
