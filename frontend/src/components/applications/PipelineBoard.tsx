"use client";

import clsx from "clsx";
import { CalendarClock, Check, Globe, Mail, MoreHorizontal, Plus } from "lucide-react";
import Link from "next/link";
import { DropdownMenu } from "radix-ui";
import { useEffect, useRef, useState } from "react";
import { useToast } from "@/components/Toast";
import { Button, Modal } from "@/components/kit";
import { api, errorMessage } from "@/lib/api";
import { ALL_STAGES, CLOSED_STAGES, followUpInfo, formatDate, formatDateTime, OPEN_STAGES, STAGE_LABEL } from "@/lib/format";
import type { ApplicationRow, Stage } from "@/lib/types";
import { COLUMN_TINT, STAGE_STYLE, StagePill } from "./StagePill";

type Column = { id: Stage | "closed"; label: string; stages: Stage[] };
const COLUMNS: Column[] = [
  ...OPEN_STAGES.map((s) => ({ id: s, label: STAGE_LABEL[s], stages: [s] })),
  { id: "closed", label: "Closed", stages: CLOSED_STAGES },
];

/**
 * Applications by stage, laid out like a Notion board: tinted columns, compact cards. Cards move by dragging, or from
 * the "…" menu on each card, which also works with a keyboard and on touch screens. Dropping on "Closed" asks how it ended.
 */
export function PipelineBoard({
  items,
  onChanged,
  onAdd,
}: {
  items: ApplicationRow[];
  onChanged: (next?: ApplicationRow[]) => void;
  /** Opens "Add application" set to a column's stage. */
  onAdd: (stage: Stage) => void;
}) {
  const toast = useToast();
  const [dragging, setDragging] = useState<ApplicationRow | null>(null);
  const [over, setOver] = useState<Column["id"] | null>(null);
  const [closing, setClosing] = useState<ApplicationRow | null>(null);
  // The card that just moved gets a short highlight in its new column, so the eye can find where it landed.
  const [landed, setLanded] = useState<string | null>(null);
  const landedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(landedTimer.current), []);

  async function move(a: ApplicationRow, stage: Stage) {
    if (a.stage === stage) return;
    const from = a.stage;
    onChanged(items.map((x) => (x.id === a.id ? { ...x, stage } : x)));
    setLanded(a.id);
    clearTimeout(landedTimer.current);
    landedTimer.current = setTimeout(() => setLanded(null), 1400);
    try {
      await api(`/applications/${a.id}/tracking`, { method: "PATCH", body: { stage } });
      toast("good", `${a.job.company} moved to ${STAGE_LABEL[stage]}.`);
      onChanged();
    } catch (err) {
      // Put the card back where it was before telling the user why.
      onChanged(items.map((x) => (x.id === a.id ? { ...x, stage: from } : x)));
      toast("bad", errorMessage(err));
    }
  }

  function drop(col: Column) {
    const a = dragging;
    setDragging(null);
    setOver(null);
    if (!a?.stage || col.stages.includes(a.stage)) return;
    if (col.id === "closed") setClosing(a);
    else void move(a, col.id);
  }

  return (
    <>
      <div className="-mx-4 overflow-x-auto px-4 pb-4 sm:-mx-1 sm:px-1">
        <div className="flex min-h-[calc(100vh-17rem)] items-stretch gap-2.5">
          {COLUMNS.map((col) => {
            const cards = items.filter((a) => a.stage && col.stages.includes(a.stage));
            const isTarget = over === col.id && dragging?.stage && !col.stages.includes(dragging.stage);
            return (
              <section
                key={col.id}
                aria-label={`${col.label}, ${cards.length} ${cards.length === 1 ? "application" : "applications"}`}
                onDragOver={(e) => {
                  if (!dragging) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  if (over !== col.id) setOver(col.id);
                }}
                onDragLeave={(e) => {
                  // Moving onto a card inside the column fires dragleave too; only clear when the pointer leaves the column.
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((o) => (o === col.id ? null : o));
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  drop(col);
                }}
                className={clsx(
                  "flex min-w-[200px] max-w-[300px] flex-1 basis-0 flex-col rounded-lg p-1.5 transition-shadow duration-150",
                  COLUMN_TINT[col.id],
                  isTarget && "shadow-[inset_0_0_0_1.5px_rgba(18,24,38,0.18)]",
                )}
              >
                <header className="flex h-9 items-center gap-2 px-1.5">
                  {col.id === "closed" ? (
                    <span className="inline-flex h-[22px] items-center rounded-[5px] bg-[#e6e3ec] px-2 text-[12.5px] font-medium text-[#564f6b]">
                      Closed
                    </span>
                  ) : (
                    <StagePill stage={col.id} />
                  )}
                  <span className="text-[13px] text-faint tabular-nums">{cards.length}</span>
                  {col.id !== "closed" && (
                    <button
                      type="button"
                      onClick={() => onAdd(col.id as Stage)}
                      aria-label={`Add an application to ${col.label}`}
                      className="ml-auto grid size-6 place-items-center rounded text-faint hover:bg-black/5 hover:text-ink focus-visible:outline-2 focus-visible:outline-signal"
                    >
                      <Plus className="size-4" />
                    </button>
                  )}
                </header>

                <ul className="flex flex-1 flex-col gap-1.5 pt-0.5">
                  {isTarget && (
                    <li
                      aria-hidden
                      className="h-[70px] flex-none rounded-md border border-dashed border-black/15 bg-white/60 motion-safe:animate-in motion-safe:fade-in"
                    />
                  )}
                  {cards.map((a) => (
                    <BoardCard
                      key={a.id}
                      a={a}
                      showOutcome={col.id === "closed"}
                      dragging={dragging?.id === a.id}
                      landed={landed === a.id}
                      onDragStart={() => setDragging(a)}
                      onDragEnd={() => {
                        setDragging(null);
                        setOver(null);
                      }}
                      onMove={(s) => void move(a, s)}
                    />
                  ))}
                  {col.id !== "closed" && (
                    <li className="flex-none">
                      <button
                        type="button"
                        onClick={() => onAdd(col.id as Stage)}
                        className="flex h-8 w-full items-center gap-1.5 rounded-md px-2 text-[13px] text-faint hover:bg-black/[0.04] hover:text-ink-2 focus-visible:outline-2 focus-visible:outline-signal"
                      >
                        <Plus className="size-3.5" /> New
                      </button>
                    </li>
                  )}
                  {col.id === "closed" && cards.length === 0 && !isTarget && (
                    <li className="px-2 py-1.5 text-[13px] text-faint">Accepted, rejected and withdrawn applications end up here.</li>
                  )}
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
            <button
              key={s}
              type="button"
              onClick={() => {
                const a = closing!;
                setClosing(null);
                void move(a, s);
              }}
              className="flex h-11 items-center justify-center rounded-lg border border-line bg-card hover:border-line-strong hover:bg-paper focus-visible:outline-2 focus-visible:outline-signal"
            >
              <StagePill stage={s} />
            </button>
          ))}
        </div>
      </Modal>
    </>
  );
}

function BoardCard({
  a,
  showOutcome,
  dragging,
  landed,
  onDragStart,
  onDragEnd,
  onMove,
}: {
  a: ApplicationRow;
  showOutcome: boolean;
  dragging: boolean;
  landed: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
  onMove: (s: Stage) => void;
}) {
  const open = a.stage && !CLOSED_STAGES.includes(a.stage);
  const follow = open ? followUpInfo(a.followUpAt) : null;
  return (
    <li
      draggable
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", a.id);
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      className={clsx(
        "group relative flex-none cursor-grab rounded-md bg-card px-2.5 pt-2 pb-2.5 active:cursor-grabbing",
        "shadow-[0_0_0_1px_rgba(18,24,38,0.07),0_1px_2px_rgba(18,24,38,0.06)] transition-[box-shadow,opacity,background-color] duration-150",
        "hover:bg-[#fbfbfa]",
        dragging && "opacity-40",
        landed && "shadow-[0_0_0_1.5px_rgba(18,24,38,0.35),0_4px_12px_-4px_rgba(18,24,38,0.2)]",
      )}
    >
      <Link
        href={`/applications/${a.id}`}
        draggable={false}
        className="block pr-6 after:absolute after:inset-0 after:rounded-md focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-signal"
      >
        <span className="block text-[14px] leading-snug font-medium text-ink">{a.job.title}</span>
      </Link>
      <div className="mt-0.5 truncate text-[12.5px] text-muted-foreground">{a.job.company}</div>

      <div className="mt-2 space-y-1 text-[12px] text-muted-foreground">
        <div className="flex items-center gap-1.5">
          {a.method === "email" ? <Mail className="size-3.5 text-faint" /> : <Globe className="size-3.5 text-faint" />}
          {a.method === "email" ? "Emailed" : "Applied"} {formatDate(a.sentAt)}
        </div>
        {a.nextInterviewAt && (
          <div className="flex items-center gap-1.5 font-medium text-[#8c4a0c]">
            <CalendarClock className="size-3.5" /> {formatDateTime(a.nextInterviewAt)}
          </div>
        )}
        {follow?.due && (
          <div className={clsx("flex items-center gap-1.5 font-medium", follow.tone === "bad" ? "text-bad" : "text-warn")}>
            <span className={clsx("size-1.5 rounded-full", follow.tone === "bad" ? "bg-bad" : "bg-warn")} aria-hidden />
            {follow.label}
          </div>
        )}
      </div>
      {showOutcome && a.stage && <StagePill stage={a.stage} className="mt-2" />}

      {a.stage && <CardMenu a={a} onMove={onMove} />}
    </li>
  );
}

/** "…" on each card: move it to another stage. Shown on hover, on keyboard focus, and always on touch screens. */
function CardMenu({ a, onMove }: { a: ApplicationRow; onMove: (s: Stage) => void }) {
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger
        aria-label={`Move ${a.job.title} at ${a.job.company}`}
        className={clsx(
          "absolute top-1.5 right-1.5 z-10 grid size-6 place-items-center rounded text-faint",
          "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100",
          "hover:bg-black/5 hover:text-ink focus-visible:outline-2 focus-visible:outline-signal data-[state=open]:bg-black/5",
        )}
      >
        <MoreHorizontal className="size-4" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="start"
          sideOffset={4}
          className="z-50 min-w-48 rounded-lg border border-line bg-card p-1 shadow-[var(--shadow-pop)] motion-safe:data-[state=open]:animate-in motion-safe:data-[state=open]:fade-in motion-safe:data-[state=open]:zoom-in-95"
        >
          <DropdownMenu.Label className="px-2 pt-1 pb-1.5 text-[12px] text-faint">Move to</DropdownMenu.Label>
          {ALL_STAGES.map((s) => (
            <DropdownMenu.Item
              key={s}
              onSelect={() => onMove(s)}
              className="flex h-8 cursor-default items-center gap-2 rounded-md px-2 text-[13px] outline-none select-none data-[highlighted]:bg-paper"
            >
              <span className={clsx("size-2 rounded-full", STAGE_STYLE[s].dot)} aria-hidden />
              <span className="flex-1">{STAGE_LABEL[s]}</span>
              {a.stage === s && <Check className="size-3.5 text-faint" />}
            </DropdownMenu.Item>
          ))}
          <DropdownMenu.Separator className="my-1 h-px bg-line" />
          <DropdownMenu.Item asChild className="flex h-8 items-center rounded-md px-2 text-[13px] outline-none data-[highlighted]:bg-paper">
            <Link href={`/applications/${a.id}`}>Open application</Link>
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
