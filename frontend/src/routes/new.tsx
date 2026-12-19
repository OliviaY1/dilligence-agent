import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { ArrowRight, Info, Wand2 } from "lucide-react";
import { useState } from "react";
import { AppShell, PageBody, PageHeader } from "@/components/app-shell";
import { Button, Card, Input, Label, Textarea } from "@/components/ui-kit";
import { NETWORKS, OAKVILLE_COMPANY, OAKVILLE_THESIS } from "@/lib/mock-data";
import { uid } from "@/lib/mock-service";
import { useStore } from "@/lib/store";

export const Route = createFileRoute("/new")({
  head: () => ({
    meta: [
      { title: "New Diligence — Diligence Live" },
      {
        name: "description",
        content: "Start a new diligence project with a target company and investment thesis.",
      },
      { property: "og:title", content: "New Diligence — Diligence Live" },
      {
        property: "og:description",
        content: "Start a new diligence project with a target company and investment thesis.",
      },
    ],
  }),
  component: NewDiligence,
});

function NewDiligence() {
  // Empty by default; "Use sample" fills in the Oakville demo.
  const [company, setCompany] = useState("");
  const [thesis, setThesis] = useState("");
  const { addProject } = useStore();
  const navigate = useNavigate();

  const create = () => {
    const id = uid("p");
    addProject({
      id,
      company: company.trim(),
      thesis: thesis.trim(),
      status: "Draft",
      networks: NETWORKS.map((n) => ({ ...n })),
      experts: [],
      interviews: [],
      updatedAt: new Date().toISOString(),
    });
    navigate({ to: "/projects/$projectId", params: { projectId: id } });
  };

  return (
    <AppShell>
      <PageHeader
        crumb
        title="New diligence"
        actions={
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setCompany(OAKVILLE_COMPANY);
              setThesis(OAKVILLE_THESIS);
            }}
          >
            <Wand2 /> Use sample
          </Button>
        }
      />
      <PageBody narrow>
        <Card className="space-y-5 p-5">
          <div>
            <Label htmlFor="company">Target company</Label>
            <Input
              id="company"
              value={company}
              placeholder="Type the company name, e.g. Maple Ridge Veterinary Group"
              onChange={(e) => setCompany(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="thesis">Investment thesis</Label>
            <Textarea
              id="thesis"
              rows={16}
              value={thesis}
              placeholder={
                "Type your investment thesis, one claim per line. For example:\n\n" +
                "Client Loyalty: We believe pet owners stay for years because they trust its vets.\n" +
                "Pricing Power: We believe it can raise prices 5% a year without losing clients."
              }
              onChange={(e) => setThesis(e.target.value)}
              className="min-h-80 resize-y"
            />
            <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
              <Info className="size-3.5" /> One claim per line: “Label: We believe …”
            </p>
          </div>
          <div className="flex justify-end border-t pt-4">
            <Button onClick={create} disabled={!company.trim() || !thesis.trim()}>
              Continue <ArrowRight />
            </Button>
          </div>
        </Card>
      </PageBody>
    </AppShell>
  );
}
