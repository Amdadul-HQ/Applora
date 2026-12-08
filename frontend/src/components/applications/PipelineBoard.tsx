"use client";

import clsx from "clsx";
import { CalendarClock, Globe, Mail } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { useToast } from "@/components/Toast";
import { Badge, Button, Modal } from "@/components/kit";
import { api, errorMessage } from "@/lib/api";
import { CLOSED_STAGES, followUpInfo, formatDate, formatDateTime, OPEN_STAGES, STAGE_LABEL, STAGE_TONE } from "@/lib/format";
import type { ApplicationRow, Stage } from "@/lib/types";
import { StagePicker } from "./StagePicker";

type Column = { id: Stage | "closed"; label: string; stages: Stage[] };
const COLUMNS: Column[] = [
  ...OPEN_STAGES.map((s) => ({ id: s, label: STAGE_LABEL[s], stages: [s] })),
  { id: "closed", label: "Closed", stages: CLOSED_STAGES },
];

/**
 * Applications by stage. Cards can be dragged between columns, or moved with the select on each card (which also works
 * with a keyboard and on phones). Dropping on "Closed" asks how it ended.
 */
export function PipelineBoard({ items, onChanged }: { items: ApplicationRow[]; onChanged: (next?: ApplicationRow[]) => void }) {
  const toast = useToast();
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<Column["id"] | null>(null);
  const [closing, setClosing] = useState<ApplicationRow | null>(null);

  async function move(a: ApplicationRow, stage: Stage) {
    if (a.stage === stage) return;
    // Show the move straight away; the server answer then confirms or undoes it.
    onChanged(items.map((x) => (x.id === a.id ? { ...x, stage } : x)));
    try {
      await api(`/applications/${a.id}/tracking`, { method: "PATCH", body: { stage } });
      toast("good", `${a.job.company}: moved to ${STAGE_LABEL[stage]}.`);
    } catch (err) {
      toast("bad", errorMessage(err));
    }
    onChanged();
  }

  function drop(col: Column) {
    const a = items.find((x) => x.id === dragging);
    setDragging(null);
    setOver(null);
    if (!a || !a.stage || col.stages.includes(a.stage)) return;
    if (col.id === "closed") setClosing(a);
    else void move(a, col.id);
  }

  return (
    <>
      <div className="-mx-4 overflow-x-auto px-4 pb-2 sm:mx-0 sm:px-0">
        <div className="grid min-w-[1000px] grid-cols-5 gap-3">
          {COLUMNS.map((col) => {
            const cards = items.filter((a) => a.stage && col.stages.includes(a.stage));
            return (
              <section
                key={col.id}
                aria-label={`${col.label}, ${cards.length}`}
                onDragOver={(e) => {
                  if (!dragging) return;
                  e.preventDefault();
                  setOver(col.id);
                }}
                onDragLeave={() => setOver((o) => (o === col.id ? null : o))}
                onDrop={() => drop(col)}
                className={clsx(
                  "flex min-h-[320px] flex-col rounded-[var(--radius-card)] border bg-paper/70 p-2 transition-colors",
                  over === col.id ? "border-signal bg-signal-soft/40" : "border-line",
                )}
              >
                <h2 className="flex items-center justify-between px-1.5 pt-1 pb-2.5 text-[13px] font-semibold text-ink">
                  {col.label}
                  <span className="rounded-full bg-card px-2 py-0.5 text-xs font-medium text-muted-foreground">{cards.length}</span>
                </h2>
                <ul className="flex flex-1 flex-col gap-2">
                  {cards.map((a) => (
                    <BoardCard
                      key={a.id}
                      a={a}
                      dragging={dragging === a.id}
                      onDragStart={() => setDragging(a.id)}
                      onDragEnd={() => setDragging(null)}
                      onMove={(s) => move(a, s)}
                    />
                  ))}
                  {cards.length === 0 && <li className="px-1.5 py-6 text-center text-xs text-muted-foreground">Nothing here</li>}
                </ul>
              </section>
            );
          })}
        </div>
      </div>

      <Modal
        open={!!closing}
        onClose={() => setClosing(null)}
        title="How did it end?"
        description={closing ? `${closing.job.title} at ${closing.job.company}` : undefined}
        footer={
          <Button variant="ghost" onClick={() => setClosing(null)}>
            Cancel
          </Button>
        }
      >
        <div className="grid gap-2 sm:grid-cols-3">
          {CLOSED_STAGES.map((s) => (
            <Button
              key={s}
              onClick={() => {
                const a = closing!;
                setClosing(null);
                void move(a, s);
              }}
            >
              {STAGE_LABEL[s]}
            </Button>
          ))}
        </div>
      </Modal>
    </>
  );
}

function BoardCard({
  a,
  dragging,
  onDragStart,
  onDragEnd,
  onMove,
}: {
  a: ApplicationRow;
  dragging: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
  onMove: (s: Stage) => void;
}) {
  const follow = a.stage && !CLOSED_STAGES.includes(a.stage) ? followUpInfo(a.followUpAt) : null;
  return (
    <li
      draggable
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "move";
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      className={clsx(
        "cursor-grab rounded-xl border border-line bg-card p-3 shadow-[var(--shadow-card)] active:cursor-grabbing",
        dragging && "opacity-50",
      )}
    >
      <Link href={`/applications/${a.id}`} className="block rounded focus-visible:outline-2 focus-visible:outline-signal">
        <div className="text-[13.5px] leading-snug font-medium text-ink">{a.job.title}</div>
        <div className="mt-0.5 truncate text-[12.5px] text-muted-foreground">{a.job.company}</div>
      </Link>
      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[12px] text-muted-foreground">
        {a.method === "email" ? (
          <Mail className="size-3.5" aria-label="Sent by email" />
        ) : (
          <Globe className="size-3.5" aria-label="Applied elsewhere" />
        )}
        <span>{a.sentAt ? formatDate(a.sentAt) : ""}</span>
      </div>
      {(a.nextInterviewAt || (follow && follow.due)) && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {a.nextInterviewAt && (
            <Badge tone="signal">
              <CalendarClock className="size-3" /> {formatDateTime(a.nextInterviewAt)}
            </Badge>
          )}
          {follow?.due && <Badge tone={follow.tone}>{follow.label}</Badge>}
        </div>
      )}
      {a.stage && CLOSED_STAGES.includes(a.stage) && (
        <div className="mt-2">
          <Badge tone={STAGE_TONE[a.stage]}>{STAGE_LABEL[a.stage]}</Badge>
        </div>
      )}
      {a.stage && (
        <StagePicker
          label={`Stage for ${a.job.title} at ${a.job.company}`}
          value={a.stage}
          onChange={onMove}
          className="mt-2.5 h-8 text-[12.5px]"
        />
      )}
    </li>
  );
}
