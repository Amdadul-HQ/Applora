"use client";

import clsx from "clsx";
import { Bot, Inbox, Send, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import { ApplicationEditor } from "@/components/ApplicationEditor";
import { useConfirm } from "@/components/confirm";
import { useToast } from "@/components/Toast";
import { Badge, Button, Card, Empty, LoadError, Skeleton } from "@/components/kit";
import { Checkbox } from "@/components/ui/checkbox";
import { Button as ShadButton } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api, errorMessage, fetcher } from "@/lib/api";
import { DELIVERY_LABEL as LABEL, DELIVERY_TONE as TONE, PROVIDER_LABEL, timeAgo } from "@/lib/format";
import type { ApplicationRow, ApplicationStatus } from "@/lib/types";

const TABS: { id: ApplicationStatus | "all"; label: string }[] = [
  { id: "all", label: "All" },
  { id: "draft", label: "Drafts" },
  { id: "queued", label: "Sending soon" },
  { id: "failed", label: "Failed" },
];

/** Drafts and emails still on their way: approve, edit, send or delete them here. */
export function Outbox({ onChanged }: { onChanged?: () => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [status, setStatus] = useState<ApplicationStatus | "all">("all");
  const {
    data,
    mutate: refresh,
    error,
  } = useSWR<{ items: ApplicationRow[] }>(`/applications?view=outbox&status=${status}&pageSize=200`, fetcher, {
    refreshInterval: (d) => (d?.items.some((a) => a.status === "queued" || a.status === "sending") ? 2500 : 0),
  });
  const mutate = async () => {
    await refresh();
    onChanged?.();
  };
  const [selected, setSelected] = useState<string[]>([]);
  const [editing, setEditing] = useState<ApplicationRow | null>(null);
  const [busy, setBusy] = useState(false);

  const sendable = data?.items.filter((a) => a.status === "draft" || a.status === "failed") ?? [];

  async function send(ids: string[]) {
    setBusy(true);
    try {
      const res = await api<{ queued: number }>("/applications/send", { body: { ids } });
      toast("good", `${res.queued} application${res.queued === 1 ? "" : "s"} queued for sending.`);
      setSelected([]);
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
    await mutate();
  }

  return (
    <div>
      <Tabs
        value={status}
        onValueChange={(v) => {
          setSelected([]);
          setStatus(v as ApplicationStatus | "all");
        }}
        className="mb-4"
      >
        <TabsList variant="line" className="h-auto w-full justify-start gap-1 rounded-none border-b border-line p-0">
          {TABS.map((t) => (
            <TabsTrigger
              key={t.id}
              value={t.id}
              className="flex-none px-3.5 py-2.5 after:bg-signal group-data-horizontal/tabs:after:-bottom-px data-active:font-medium data-active:text-ink"
            >
              {t.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      {selected.length > 0 && (
        <div className="mb-3 flex justify-end">
          <Button variant="primary" icon={<Send className="size-4" />} loading={busy} onClick={() => send(selected)}>
            Approve and send {selected.length}
          </Button>
        </div>
      )}
      {!data && error ? (
        <LoadError error={error} onRetry={() => mutate()} />
      ) : !data ? (
        <Skeleton className="h-64" />
      ) : data.items.length === 0 ? (
        <Empty
          icon={<Inbox className="size-5" />}
          title="Your outbox is empty"
          description="Drafts wait here until you send them. Open a job and click Apply by email, or set up auto-apply to write drafts for your best matches."
          action={
            <ShadButton asChild>
              <Link href="/jobs">Browse jobs</Link>
            </ShadButton>
          }
        />
      ) : (
        <Card className="overflow-hidden">
          {sendable.length > 1 && (
            <div className="flex items-center gap-3 border-b border-line bg-paper/60 px-4 py-2.5 text-sm">
              <Checkbox
                className="data-[state=checked]:border-signal data-[state=checked]:bg-signal"
                checked={selected.length === sendable.length}
                onCheckedChange={(v) => setSelected(v === true ? sendable.map((a) => a.id) : [])}
                aria-label="Select all drafts"
              />
              <span className="text-muted-foreground">Select all {sendable.length} drafts</span>
            </div>
          )}
          <ul className="divide-y divide-line">
            {data.items.map((a) => {
              const canSend = a.status === "draft" || a.status === "failed";
              return (
                <li key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3.5 hover:bg-paper/50">
                  <Checkbox
                    className={clsx("data-[state=checked]:border-signal data-[state=checked]:bg-signal", !canSend && "invisible")}
                    checked={selected.includes(a.id)}
                    onCheckedChange={(v) => setSelected((s) => (v === true ? [...s, a.id] : s.filter((x) => x !== a.id)))}
                    aria-label={`Select ${a.job.title}`}
                  />
                  <ShadButton
                    variant="ghost"
                    onClick={() => setEditing(a)}
                    className="h-auto min-w-0 flex-1 flex-col items-stretch gap-0 whitespace-normal p-0 text-left font-normal hover:bg-transparent"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-ink">{a.job.title}</span>
                      <span className="text-sm text-muted-foreground">at {a.job.company}</span>
                      {a.origin === "auto" && (
                        <Badge tone="info">
                          <Bot className="size-3" /> Auto
                        </Badge>
                      )}
                    </div>
                    <div className="mt-0.5 truncate text-[12.5px] text-muted-foreground">
                      To {a.toEmail}
                      {a.mailbox ? ` · from ${a.mailbox.email} (${PROVIDER_LABEL[a.mailbox.provider]})` : ""}
                      {a.resume ? ` · ${a.resume.label}` : ""}
                    </div>
                    {a.status === "failed" && a.error && <div className="mt-1 text-[12.5px] text-bad">{a.error}</div>}
                  </ShadButton>
                  <div className="flex items-center gap-3">
                    <span className="text-xs text-faint">{timeAgo(a.sentAt ?? a.updatedAt)}</span>
                    <Badge tone={TONE[a.status]}>{LABEL[a.status]}</Badge>
                    {canSend && (
                      <>
                        <Button size="sm" variant="primary" onClick={() => send([a.id])} disabled={busy}>
                          {a.status === "failed" ? "Retry" : "Send"}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-bad"
                          icon={<Trash2 className="size-3.5" />}
                          onClick={() => remove(a)}
                          aria-label="Delete draft"
                        />
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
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
