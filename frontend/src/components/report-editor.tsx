import {
  Check,
  Copy,
  Download,
  Eye,
  FileDown,
  FileText,
  ListChecks,
  Loader2,
  PencilLine,
  RotateCcw,
  Sparkles,
  Undo2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, ConfirmDialog, Input, Select, Sheet, Textarea } from "@/components/ui-kit";
import { apiUrl, readBackendJson } from "@/lib/backend";
import { renderMarkdown } from "@/lib/markdown";
import {
  downloadFile,
  newReportDraft,
  printReport,
  REPORT_SECTIONS,
  REPORT_TEMPLATES,
  reportBasis,
  reportDocument,
  reportFileName,
  reportTitle,
} from "@/lib/report";
import type { DiligenceProject, ReportDraft } from "@/lib/types";
import { cn } from "@/lib/utils";

type Update = (fn: (p: DiligenceProject) => DiligenceProject) => void;

/** "Export report" on the Findings page: opens the report editor. */
export function ExportReportButton({
  project,
  update,
  disabled,
}: {
  project: DiligenceProject;
  update: Update;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" size="sm" disabled={disabled} onClick={() => setOpen(true)}>
        <FileText /> Export report
      </Button>
      {open && <ReportEditor project={project} update={update} onClose={() => setOpen(false)} />}
    </>
  );
}

/**
 * The report as Markdown on the left and the formatted page on the right (one
 * at a time on a phone). Every edit is saved on the project, so the draft is
 * there next time; the formatted page is what "Export PDF" prints.
 */
export function ReportEditor({
  project,
  update,
  onClose,
}: {
  project: DiligenceProject;
  update: Update;
  onClose: () => void;
}) {
  const basis = reportBasis(project);
  // The saved draft, unless the findings changed and nobody edited it: then a fresh one.
  const [draft, setDraft] = useState<ReportDraft>(() => {
    const saved = project.report;
    return saved && (saved.basedOn === basis || saved.edited)
      ? saved
      : newReportDraft(project, new Date(), saved?.sections);
  });
  const [view, setView] = useState<"edit" | "preview">("edit");
  /** Sections to rebuild with, waiting for the team to confirm losing their edits. */
  const [confirmRebuild, setConfirmRebuild] = useState<readonly string[] | null>(null);
  const sections = draft.sections ?? REPORT_SECTIONS.map(([id]) => id);
  const template =
    REPORT_TEMPLATES.find((t) => t.sections.join() === sections.join())?.id ?? "custom";
  const [instruction, setInstruction] = useState("");
  const [adjusting, setAdjusting] = useState(false);
  const [adjustError, setAdjustError] = useState("");
  const [undo, setUndo] = useState<ReportDraft | null>(null);
  const [copied, setCopied] = useState(false);
  const outdated = draft.basedOn !== basis;
  const title = reportTitle(project);

  const save = useCallback(
    (d: ReportDraft) => {
      setDraft(d);
      update((p) => ({ ...p, report: d }));
    },
    [update],
  );
  // A newly built draft is saved on opening.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    if (project.report !== draft) save(draft);
  }, [project.report, draft, save]);

  const rebuild = (s: readonly string[] = sections) => save(newReportDraft(project, new Date(), s));
  /** Rebuild with other sections, asking first if that would discard hand edits. */
  const reformat = (s: readonly string[]) => (draft.edited ? setConfirmRebuild(s) : rebuild(s));
  const toggle = (id: string) =>
    reformat(REPORT_SECTIONS.map(([x]) => x).filter((x) => (x === id) !== sections.includes(x)));

  const adjust = async () => {
    if (!instruction.trim() || adjusting) return;
    setAdjusting(true);
    setAdjustError("");
    try {
      const res = await fetch(apiUrl("/api/report-adjust"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: project.id, markdown: draft.markdown, instruction }),
      });
      const body = await readBackendJson<{ markdown?: string; error?: string }>(res);
      if (!res.ok || !body.markdown) throw new Error(body.error ?? `HTTP ${res.status}`);
      setUndo(draft);
      save({ ...draft, markdown: body.markdown, edited: true });
      setInstruction("");
    } catch (e) {
      setAdjustError(e instanceof Error ? e.message : String(e));
    } finally {
      setAdjusting(false);
    }
  };

  return (
    <Sheet open onClose={onClose} width="max-w-[1280px]">
      <header className="flex flex-wrap items-center gap-2 border-b px-4 py-3 md:px-5">
        <div className="mr-auto min-w-0">
          <h2 className="font-semibold">Findings report</h2>
          <p className="text-xs text-muted-foreground">
            Edit in Markdown. Changes are saved to this project.
          </p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          title="Rebuild the report from the current findings"
          onClick={() => reformat(sections)}
        >
          <RotateCcw /> Rebuild
        </Button>
        <Button
          variant="secondary"
          size="sm"
          onClick={() =>
            void navigator.clipboard.writeText(draft.markdown).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            })
          }
        >
          {copied ? <Check /> : <Copy />} {copied ? "Copied" : "Copy"}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => downloadFile(`${reportFileName(project)}.md`, draft.markdown)}
        >
          <Download /> Download .md
        </Button>
        <Button
          size="sm"
          title="Opens the print dialog: choose “Save as PDF”"
          onClick={() => printReport(draft.markdown, title)}
        >
          <FileDown /> Export PDF
        </Button>
        <Button variant="ghost" size="icon" aria-label="Close" onClick={onClose}>
          <X />
        </Button>
      </header>

      {outdated && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-warning-soft px-4 py-2.5 text-sm text-warning md:px-5">
          <span>The findings have changed since this draft was written.</span>
          <Button variant="secondary" size="sm" onClick={() => setConfirmRebuild(sections)}>
            <RotateCcw /> Rebuild from findings
          </Button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2.5 text-sm md:px-5">
        <label className="flex items-center gap-2">
          <span className="text-muted-foreground">Format</span>
          <Select
            value={template}
            onChange={(e) => {
              const t = REPORT_TEMPLATES.find((x) => x.id === e.target.value);
              if (t) reformat(t.sections);
            }}
          >
            {REPORT_TEMPLATES.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
            {template === "custom" && <option value="custom">Custom</option>}
          </Select>
        </label>
        <details className="relative">
          <summary className="flex h-9 cursor-pointer list-none items-center gap-1.5 rounded-md border border-input bg-card px-2.5">
            <ListChecks className="size-4" /> Sections ({sections.length})
          </summary>
          <div className="absolute left-0 z-20 mt-1 w-64 space-y-1 rounded-md border bg-card p-2 shadow-lg">
            {REPORT_SECTIONS.map(([id, label]) => (
              <label
                key={id}
                className="flex items-center gap-2 rounded px-1.5 py-1 hover:bg-muted"
              >
                <input
                  type="checkbox"
                  checked={sections.includes(id)}
                  onChange={() => toggle(id)}
                />
                {label}
              </label>
            ))}
          </div>
        </details>
        <form
          className="flex min-w-[16rem] flex-1 items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void adjust();
          }}
        >
          <Input
            aria-label="How should Claude adjust the report?"
            placeholder="Adjust with AI, e.g. “shorter, for an IC partner”"
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            className="h-9 flex-1"
          />
          <Button type="submit" size="sm" disabled={adjusting || !instruction.trim()}>
            {adjusting ? <Loader2 className="animate-spin" /> : <Sparkles />}
            {adjusting ? "Adjusting…" : "Adjust"}
          </Button>
          {undo && !adjusting && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                save(undo);
                setUndo(null);
              }}
            >
              <Undo2 /> Undo
            </Button>
          )}
        </form>
      </div>
      {adjustError && (
        <p className="border-b px-4 py-2 text-sm text-destructive md:px-5">
          Adjust failed: {adjustError}
        </p>
      )}

      <div className="flex gap-1 border-b px-4 py-2 md:hidden" role="tablist">
        {(
          [
            ["edit", "Edit", <PencilLine key="i" />],
            ["preview", "Preview", <Eye key="i" />],
          ] as const
        ).map(([id, label, icon]) => (
          <Button
            key={id}
            role="tab"
            aria-selected={view === id}
            variant={view === id ? "secondary" : "ghost"}
            size="sm"
            onClick={() => setView(id)}
          >
            {icon} {label}
          </Button>
        ))}
      </div>

      <div className="grid min-h-0 flex-1 md:grid-cols-2">
        <div
          className={cn(
            "min-h-0 flex-col md:flex md:border-r",
            view === "edit" ? "flex" : "hidden",
          )}
        >
          <Textarea
            aria-label="Report (Markdown)"
            spellCheck
            value={draft.markdown}
            onChange={(e) => save({ ...draft, markdown: e.target.value, edited: true })}
            className="min-h-0 flex-1 resize-none rounded-none border-0 bg-card p-5 font-mono text-[13px] focus:ring-0"
          />
          <p className="border-t px-5 py-2 font-mono text-[11px] text-muted-foreground">
            # Heading · **bold** · *italic* · - list · 1. list · &gt; quote · | table |
          </p>
        </div>
        <div className={cn("min-h-0 bg-muted md:block", view === "preview" ? "block" : "hidden")}>
          <ReportPreview markdown={draft.markdown} title={title} />
        </div>
      </div>

      <ConfirmDialog
        open={!!confirmRebuild}
        onClose={() => setConfirmRebuild(null)}
        onConfirm={() => confirmRebuild && rebuild(confirmRebuild)}
        title="Rebuild the report?"
        description="It is written again from the current findings. Your edits to this draft are replaced."
        confirmLabel="Rebuild"
      />
    </Sheet>
  );
}

/**
 * The formatted report, as it will print. The frame loads once and its page is
 * rewritten on each edit, so the scroll position stays where it was.
 */
function ReportPreview({ markdown, title }: { markdown: string; title: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const shell = useMemo(() => reportDocument("", title), [title]);
  const html = useMemo(() => renderMarkdown(markdown), [markdown]);
  const paint = useCallback(() => {
    const main = frame.current?.contentDocument?.querySelector("main");
    if (main) main.innerHTML = html;
  }, [html]);
  useEffect(paint, [paint]);
  return (
    <iframe
      ref={frame}
      title="Report preview"
      srcDoc={shell}
      onLoad={paint}
      // No scripts run inside; same origin so the page can be rewritten from here.
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      className="block h-full w-full bg-white"
    />
  );
}
