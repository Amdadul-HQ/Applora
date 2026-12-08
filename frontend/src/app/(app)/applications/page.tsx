"use client";

import { KanbanSquare, List, Plus, Send } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import useSWR from "swr";
import { AddApplicationModal } from "@/components/applications/AddApplicationModal";
import { ApplicationListView } from "@/components/applications/ApplicationListView";
import { Outbox } from "@/components/applications/Outbox";
import { PipelineBoard } from "@/components/applications/PipelineBoard";
import { Button, Empty, LoadError, PageHeader, Skeleton } from "@/components/kit";
import { Button as ShadButton } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { fetcher } from "@/lib/api";
import type { ApplicationList, Stage } from "@/lib/types";

type View = "board" | "list" | "outbox";

function ApplicationsInner() {
  const params = useSearchParams();
  const router = useRouter();
  // Old links such as ?status=draft open the outbox.
  const view: View = (params.get("view") as View) ?? (params.get("status") ? "outbox" : "board");
  // false = closed; otherwise the stage the new application starts on.
  const [adding, setAdding] = useState<false | Stage>(false);
  const board = useSWR<ApplicationList>("/applications?view=pipeline&pageSize=500", fetcher);
  const outboxCount = board.data?.counts.outbox ?? 0;

  return (
    <div>
      <PageHeader
        title="Applications"
        description="Every application in one place, from the first email to the offer."
        actions={
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setAdding("applied")}>
            Add application
          </Button>
        }
      />

      <Tabs
        value={view}
        onValueChange={(v) => router.replace(v === "board" ? "/applications" : `/applications?view=${v}`)}
        className="mb-5"
      >
        <TabsList variant="line" className="h-auto w-full justify-start gap-1 rounded-none border-b border-line p-0">
          {[
            { id: "board", label: "Board", icon: KanbanSquare },
            { id: "list", label: "List", icon: List },
            { id: "outbox", label: outboxCount ? `Outbox (${outboxCount})` : "Outbox", icon: Send },
          ].map((t) => (
            <TabsTrigger
              key={t.id}
              value={t.id}
              className="flex-none gap-1.5 px-3.5 py-2.5 after:bg-signal group-data-horizontal/tabs:after:-bottom-px data-active:font-medium data-active:text-ink"
            >
              <t.icon className="size-4" /> {t.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      {view === "board" &&
        (!board.data && board.error ? (
          <LoadError error={board.error} onRetry={() => board.mutate()} />
        ) : !board.data ? (
          <Skeleton className="h-80" />
        ) : board.data.items.length === 0 ? (
          <Empty
            icon={<KanbanSquare className="size-5" />}
            title="No applications out yet"
            description="Send one from a job page, mark a job as applied, or add one you made elsewhere. They'll move across this board as you hear back."
            action={
              <div className="flex flex-wrap justify-center gap-2">
                <Button variant="primary" onClick={() => setAdding("applied")}>
                  Add application
                </Button>
                <ShadButton variant="outline" asChild>
                  <Link href="/jobs">Browse jobs</Link>
                </ShadButton>
              </div>
            }
          />
        ) : (
          <PipelineBoard
            items={board.data.items}
            onChanged={(next) => (next ? board.mutate({ ...board.data!, items: next }, { revalidate: false }) : board.mutate())}
            onAdd={(stage) => setAdding(stage)}
          />
        ))}
      {view === "list" && <ApplicationListView />}
      {view === "outbox" && <Outbox onChanged={() => board.mutate()} />}

      <AddApplicationModal
        open={adding !== false}
        initialStage={adding || undefined}
        onClose={() => setAdding(false)}
        onAdded={() => board.mutate()}
      />
    </div>
  );
}

export default function ApplicationsPage() {
  return (
    <Suspense>
      <ApplicationsInner />
    </Suspense>
  );
}
