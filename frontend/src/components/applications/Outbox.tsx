"use client";

import clsx from "clsx";
import { Bot, Inbox, MoreHorizontal, PenLine, Send, Trash2, X } from "lucide-react";
import Link from "next/link";
import { DropdownMenu } from "radix-ui";
import { useState } from "react";
import useSWR from "swr";
import { ApplicationEditor } from "@/components/ApplicationEditor";
import { useConfirm } from "@/components/confirm";
import { useToast } from "@/components/Toast";
import { Empty, LoadError, Skeleton } from "@/components/kit";
import { Button as ShadButton } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { api, errorMessage, fetcher } from "@/lib/api";
import { PROVIDER_LABEL, timeAgo } from "@/lib/format";
import type { ApplicationRow, ApplicationStatus } from "@/lib/types";
import { DeliveryPill } from "./StagePill";

type Filter = "all" | "draft" | "queued" | "failed";
const FILTERS: { id: Filter; label: string; match: (s: ApplicationStatus) => boolean }[] = [
  { id: "all", label: "All", match: () => true },
  { id: "draft", label: "Drafts", match: (s) => s === "draft" },
  { id: "queued", label: "Sending soon", match: (s) => s === "queued" || s === "sending" },
  { id: "failed", label: "Failed", match: (s) => s === "failed" },
];

const canSend = (a: ApplicationRow) => a.status === "draft" || a.status === "failed";
const checkboxTone = "data-[state=checked]:border-ink data-[state=checked]:bg-ink";

/**
 * Drafts and emails still on their way, as one table: open a row to edit it, send one from its row, or tick several and
 * send them together from the bar that appears at the bottom.
 */
export function Outbox({ onChanged }: { onChanged?: () => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [filter, setFilter] = useState<Filter>("all");
  // One request for everything in the outbox, so each filter can show its count.
  const {
    data,
    mutate: refresh,
    error,
  } = useSWR<{ items: ApplicationRow[] }>("/applications?view=outbox&status=all&pageSize=200", fetcher, {
    refreshInterval: (d) => (d?.items.some((a) => a.status === "queued" || a.status === "sending") ? 2500 : 0),
  });
  const mutate = async () => {
    await refresh();
    onChanged?.();
  };
  const [selected, setSelected] = useState<string[]>([]);
  const [editing, setEditing] = useState<ApplicationRow | null>(null);
  const [busy, setBusy] = useState(false);

  const all = data?.items ?? [];
  const rows = all.filter((a) => FILTERS.find((f) => f.id === filter)!.match(a.status));
  const sendable = rows.filter(canSend);
  const allChecked = sendable.length > 0 && sendable.every((a) => selected.includes(a.id));
  // Most people send everything from one mailbox; the From column only earns its space when that isn't so.
  const showFrom = rows.some((a) => !a.mailbox) || new Set(rows.map((a) => a.mailbox?.email)).size > 1;

  async function send(ids: string[]) {
    setBusy(true);
    try {
      const res = await api<{ queued: number }>("/applications/send", { body: { ids } });
      toast("good", `${res.queued} application${res.queued === 1 ? "" : "s"} queued to send.`);
      setSelected((s) => s.filter((id) => !ids.includes(id)));
      await mutate();
    } catch (err) {
      toast("bad", errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove(a: ApplicationRow) {
    const ok = await confirm({
      title: "Delete this draft?",
      description: `The email to ${a.toEmail} for ${a.job.title} won't be sent.`,
      confirmLabel: "Delete draft",
      destructive: true,
    });
    if (!ok) return;
    await api(`/applications/${a.id}`, { method: "DELETE" }).catch((e) => toast("bad", errorMessage(e)));
    setSelected((s) => s.filter((id) => id !== a.id));
    await mutate();
  }

  return (
    <div>
      <div role="group" aria-label="Show" className="mb-3 flex flex-wrap items-center gap-1.5">
        {FILTERS.map((f) => {
          const n = all.filter((a) => f.match(a.status)).length;
          const active = filter === f.id;
          return (
            <button
              key={f.id}
              type="button"
              aria-pressed={active}
              onClick={() => {
                setFilter(f.id);
                setSelected([]);
              }}
              className={clsx(
                "inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] transition-colors focus-visible:outline-2 focus-visible:outline-signal",
                active ? "bg-ink text-white" : "text-ink-2 hover:bg-black/[0.05]",
                f.id === "failed" && n > 0 && !active && "text-bad",
              )}
            >
              {f.label}
              <span className={clsx("tabular-nums", active ? "text-white/60" : "text-faint")}>{data ? n : ""}</span>
            </button>
          );
        })}
      </div>

      {!data && error ? (
        <LoadError error={error} onRetry={() => mutate()} />
      ) : !data ? (
        <Skeleton className="h-64" />
      ) : rows.length === 0 ? (
        <Empty
          icon={<Inbox className="size-5" />}
          title={filter === "all" ? "Your outbox is empty" : `Nothing in ${FILTERS.find((f) => f.id === filter)!.label.toLowerCase()}`}
          description={
            filter === "all"
              ? "Drafts wait here until you send them. Open a job and click Apply by email, or set up auto-apply to write drafts for your best matches."
              : "Pick All to see everything waiting to go out."
          }
          action={
            filter === "all" ? (
              <ShadButton asChild>
                <Link href="/jobs">Browse jobs</Link>
              </ShadButton>
            ) : undefined
          }
        />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line bg-card">
          <table className="w-full min-w-[860px] border-collapse text-left text-[13.5px]">
            <thead>
              <tr className="border-b border-line text-[12.5px] text-muted-foreground">
                <th className="h-9 w-10 pl-4 font-normal">
                  {sendable.length > 0 && (
                    <Checkbox
                      className={checkboxTone}
                      checked={allChecked}
                      onCheckedChange={(v) => setSelected(v === true ? sendable.map((a) => a.id) : [])}
                      aria-label={`Select all ${sendable.length} unsent`}
                    />
                  )}
                </th>
                <th className="h-9 w-[30%] px-3 font-normal">Role</th>
                <th className="h-9 w-[15%] px-3 font-normal">Company</th>
                <th className="h-9 px-3 font-normal">To</th>
                {showFrom && <th className="h-9 w-[18%] px-3 font-normal">From</th>}
                <th className="h-9 w-[11%] px-3 font-normal">Status</th>
                <th className="h-9 w-[9%] px-3 font-normal">Updated</th>
                <th className="h-9 w-[104px] pr-3 font-normal">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => (
                <OutboxRow
                  key={a.id}
                  a={a}
                  checked={selected.includes(a.id)}
                  busy={busy}
                  showFrom={showFrom}
                  onCheck={(v) => setSelected((s) => (v ? [...s, a.id] : s.filter((x) => x !== a.id)))}
                  onOpen={() => setEditing(a)}
                  onSend={() => send([a.id])}
                  onDelete={() => remove(a)}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {selected.length > 0 && (
        <div className="pointer-events-none fixed inset-x-0 bottom-6 z-40 flex justify-center px-4 lg:left-64">
          <div
            role="region"
            aria-label="Selected drafts"
            className="pointer-events-auto flex items-center gap-1 rounded-xl bg-ink py-1.5 pr-1.5 pl-4 text-[13.5px] text-white shadow-[var(--shadow-pop)] motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-3"
          >
            <span className="mr-2 tabular-nums">{selected.length} selected</span>
            <button
              type="button"
              disabled={busy}
              onClick={() => send(selected)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-white px-3 font-medium text-ink hover:bg-white/90 focus-visible:outline-2 focus-visible:outline-signal disabled:opacity-60"
            >
              <Send className="size-3.5" /> Send {selected.length}
            </button>
            <button
              type="button"
              onClick={() => setSelected([])}
              aria-label="Clear selection"
              className="grid size-8 place-items-center rounded-lg text-white/70 hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-signal"
            >
              <X className="size-4" />
            </button>
          </div>
        </div>
      )}

      <ApplicationEditor
        application={editing}
        open={!!editing}
        onClose={() => setEditing(null)}
        onChanged={() => mutate()}
        jobLabel={editing ? `${editing.job.title} at ${editing.job.company}` : undefined}
      />
    </div>
  );
}

function OutboxRow({
  a,
  checked,
  busy,
  showFrom,
  onCheck,
  onOpen,
  onSend,
  onDelete,
}: {
  a: ApplicationRow;
  checked: boolean;
  busy: boolean;
  showFrom: boolean;
  onCheck: (v: boolean) => void;
  onOpen: () => void;
  onSend: () => void;
  onDelete: () => void;
}) {
  const unsent = canSend(a);
  return (
    <tr
      onClick={(e) => {
        if (!(e.target as HTMLElement).closest("button, a, [role=checkbox], [role=menu]")) onOpen();
      }}
      className={clsx(
        "group cursor-pointer border-b border-line/70 align-top last:border-b-0",
        checked ? "bg-[#f4f6fb]" : "hover:bg-[#fafaf8]",
      )}
    >
      <td className="py-3 pl-4">
        {unsent && (
          <Checkbox
            className={checkboxTone}
            checked={checked}
            onCheckedChange={(v) => onCheck(v === true)}
            aria-label={`Select ${a.job.title}`}
          />
        )}
      </td>
      <td className="max-w-0 px-3 py-2.5">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onOpen}
            className="truncate text-left font-medium text-ink hover:underline focus-visible:outline-2 focus-visible:outline-signal"
          >
            {a.job.title}
          </button>
          {a.origin === "auto" && (
            <span
              title="Written by auto-apply"
              className="inline-flex h-5 flex-none items-center gap-1 rounded-[5px] bg-[#dfe9fa] px-1.5 text-[11.5px] font-medium text-[#22549b]"
            >
              <Bot className="size-3" /> Auto
            </span>
          )}
        </div>
        {a.status === "failed" && a.error && <div className="mt-1 line-clamp-2 text-[12.5px] text-bad">{a.error}</div>}
      </td>
      <td className="max-w-0 px-3 py-2.5">
        <span className="block truncate text-ink-2">{a.job.company}</span>
      </td>
      <td className="max-w-0 px-3 py-2.5">
        <span className="block truncate text-ink-2" title={a.toEmail}>
          {a.toEmail || <span className="text-faint">No recipient</span>}
        </span>
      </td>
      {showFrom && (
        <td className="max-w-0 px-3 py-2.5">
          {a.mailbox ? (
            <span className="block truncate text-muted-foreground" title={`${a.mailbox.email} (${PROVIDER_LABEL[a.mailbox.provider]})`}>
              {a.mailbox.email}
            </span>
          ) : (
            <span className="text-bad">No mailbox</span>
          )}
        </td>
      )}
      <td className="px-3 py-2.5">
        <DeliveryPill status={a.status} />
      </td>
      <td className="px-3 py-2.5 whitespace-nowrap text-muted-foreground">{timeAgo(a.sentAt ?? a.updatedAt)}</td>
      <td className="py-2 pr-3">
        <div
          className={clsx(
            "flex items-center justify-end gap-0.5 transition-opacity",
            "opacity-0 group-hover:opacity-100 focus-within:opacity-100 has-[[data-state=open]]:opacity-100 [@media(hover:none)]:opacity-100",
            checked && "opacity-100",
          )}
        >
          {unsent && (
            <button
              type="button"
              disabled={busy}
              onClick={onSend}
              className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px] font-medium text-ink hover:bg-black/[0.06] focus-visible:outline-2 focus-visible:outline-signal disabled:opacity-50"
            >
              <Send className="size-3.5" /> {a.status === "failed" ? "Retry" : "Send"}
            </button>
          )}
          <DropdownMenu.Root modal={false}>
            <DropdownMenu.Trigger
              aria-label={`More for ${a.job.title}`}
              className="grid size-7 place-items-center rounded-md text-faint hover:bg-black/[0.06] hover:text-ink focus-visible:outline-2 focus-visible:outline-signal data-[state=open]:bg-black/[0.06]"
            >
              <MoreHorizontal className="size-4" />
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                align="end"
                sideOffset={4}
                className="z-50 min-w-44 rounded-lg border border-line bg-card p-1 text-[13px] shadow-[var(--shadow-pop)] motion-safe:data-[state=open]:animate-in motion-safe:data-[state=open]:fade-in motion-safe:data-[state=open]:zoom-in-95"
              >
                <DropdownMenu.Item
                  onSelect={onOpen}
                  className="flex h-8 cursor-default items-center gap-2 rounded-md px-2 outline-none data-[highlighted]:bg-paper"
                >
                  <PenLine className="size-3.5 text-faint" /> {unsent ? "Edit draft" : "View email"}
                </DropdownMenu.Item>
                {unsent && (
                  <>
                    <DropdownMenu.Item
                      onSelect={onSend}
                      disabled={busy}
                      className="flex h-8 cursor-default items-center gap-2 rounded-md px-2 outline-none data-[disabled]:opacity-50 data-[highlighted]:bg-paper"
                    >
                      <Send className="size-3.5 text-faint" /> {a.status === "failed" ? "Retry sending" : "Send now"}
                    </DropdownMenu.Item>
                    <DropdownMenu.Separator className="my-1 h-px bg-line" />
                    <DropdownMenu.Item
                      onSelect={onDelete}
                      className="flex h-8 cursor-default items-center gap-2 rounded-md px-2 text-bad outline-none data-[highlighted]:bg-bad-soft"
                    >
                      <Trash2 className="size-3.5" /> Delete draft
                    </DropdownMenu.Item>
                  </>
                )}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </div>
      </td>
    </tr>
  );
}
