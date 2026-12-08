"use client";

import clsx from "clsx";
import {
  ArrowLeft,
  Building2,
  CalendarClock,
  CalendarPlus,
  CircleDot,
  ExternalLink,
  FileText,
  Mail,
  MailOpen,
  MailWarning,
  MessageSquare,
  PenLine,
  Send,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import useSWR from "swr";
import { ApplicationEditor } from "@/components/ApplicationEditor";
import { ContactModal, ContactRow } from "@/components/applications/Contacts";
import { StagePicker } from "@/components/applications/StagePicker";
import { useConfirm } from "@/components/confirm";
import { SalaryChip } from "@/components/JobCard";
import { useToast } from "@/components/Toast";
import { Badge, Button, Card, Field, Input, LoadError, Modal, Select, Skeleton, Textarea } from "@/components/kit";
import { Button as ShadButton } from "@/components/ui/button";
import { api, ApiError, errorMessage, fetcher } from "@/lib/api";
import {
  CLOSED_STAGES,
  DELIVERY_LABEL,
  DELIVERY_TONE,
  followUpInfo,
  formatDate,
  formatDateTime,
  INTERVIEW_KIND_LABEL,
  STAGE_LABEL,
  timeAgo,
  toDateInput,
} from "@/lib/format";
import type { ApplicationDetail, Contact, Interview, InterviewKind, MailReply, Stage, TimelineEvent } from "@/lib/types";

const EVENT_ICON: Record<TimelineEvent["type"], typeof Send> = {
  created: PenLine,
  sent: Send,
  stage: CircleDot,
  note: MessageSquare,
  follow_up: CalendarClock,
  interview: CalendarPlus,
  contact: UserPlus,
  reply: MailOpen,
};

export default function ApplicationPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const { data, error, mutate } = useSWR<ApplicationDetail>(`/applications/${id}`, fetcher);
  const [editorOpen, setEditorOpen] = useState(false);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [interviewOpen, setInterviewOpen] = useState(false);
  const [contactOpen, setContactOpen] = useState(false);
  const unread = data?.replies.some((r) => !r.readAt) ?? false;

  // Opening the application counts as reading its replies, so they leave the dashboard's "New replies".
  useEffect(() => {
    if (unread) void api(`/applications/${id}/replies/read`, { method: "POST" }).catch(() => undefined);
  }, [id, unread]);

  if (error instanceof ApiError && error.status === 404) {
    return <p className="text-muted-foreground">This application doesn&apos;t exist or was deleted.</p>;
  }
  if (!data && error) return <LoadError error={error} onRetry={() => mutate()} />;
  if (!data) return <Skeleton className="h-96" />;
  const a = data.application;
  const job = data.job;
  const closed = a.stage ? CLOSED_STAGES.includes(a.stage) : false;
  const follow = a.stage && !closed ? followUpInfo(a.followUpAt) : null;

  async function track(body: { stage?: Stage; followUpAt?: string | null }, done: string) {
    try {
      await api(`/applications/${id}/tracking`, { method: "PATCH", body });
      toast("good", done);
      await mutate();
    } catch (err) {
      toast("bad", errorMessage(err));
    }
  }

  async function addNote(e: React.FormEvent) {
    e.preventDefault();
    if (!note.trim()) return;
    setSaving(true);
    try {
      await api(`/applications/${id}/notes`, { body: { body: note } });
      setNote("");
      await mutate();
    } catch (err) {
      toast("bad", errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function removeNote(ev: TimelineEvent) {
    if (!(await confirm({ title: "Delete this note?", confirmLabel: "Delete note", destructive: true }))) return;
    await api(`/applications/${id}/notes/${ev.id}`, { method: "DELETE" }).catch((e) => toast("bad", errorMessage(e)));
    await mutate();
  }

  async function removeApplication() {
    const ok = await confirm({
      title: "Delete this application?",
      description: "Its timeline, interviews and notes are deleted too. The job stays in your list.",
      confirmLabel: "Delete application",
      destructive: true,
    });
    if (!ok) return;
    try {
      await api(`/applications/${id}`, { method: "DELETE" });
      router.replace("/applications");
    } catch (err) {
      toast("bad", errorMessage(err));
    }
  }

  return (
    <div>
      <Link href="/applications" className="mb-5 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-ink">
        <ArrowLeft className="size-4" /> All applications
      </Link>

      <Card className="mb-6 p-6">
        <div className="flex flex-wrap items-start gap-6">
          <div className="min-w-0 flex-1">
            <h1 className="font-display text-[32px] leading-tight tracking-tight">{job.title}</h1>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[15px] text-ink-2">
              {data.companyKey ? (
                <Link
                  href={`/companies/${encodeURIComponent(data.companyKey)}`}
                  className="inline-flex items-center gap-1.5 font-medium hover:underline"
                >
                  <Building2 className="size-4" /> {job.company}
                </Link>
              ) : (
                <span className="font-medium">{job.company}</span>
              )}
              {job.location && <span className="text-muted-foreground">{job.location}</span>}
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
              {a.stage ? (
                <span className="inline-flex items-center gap-1.5">
                  {a.method === "email" ? <Mail className="size-4" /> : <ExternalLink className="size-4" />}
                  {a.method === "email"
                    ? `Emailed to ${a.toEmail} on ${formatDate(a.sentAt)}`
                    : `Applied outside Applora on ${formatDate(a.sentAt)}`}
                </span>
              ) : (
                <Badge tone={DELIVERY_TONE[a.status]}>{DELIVERY_LABEL[a.status]}</Badge>
              )}
              {job.salary && <SalaryChip salary={job.salary} estimated={job.salaryEstimated} />}
            </div>
          </div>

          <div className="w-full space-y-3 sm:w-64">
            {a.stage ? (
              <>
                <Field label="Stage">
                  {(fid) => (
                    <StagePicker
                      id={fid}
                      label="Stage"
                      value={a.stage!}
                      onChange={(s) => track({ stage: s }, `Moved to ${STAGE_LABEL[s]}.`)}
                    />
                  )}
                </Field>
                {!closed && (
                  <Field
                    label="Follow up on"
                    hint={follow ? <span className={follow.due ? "text-[#7a4c06]" : undefined}>{follow.label}</span> : "No reminder set."}
                  >
                    {(fid) => (
                      <div className="flex gap-2">
                        <Input
                          id={fid}
                          type="date"
                          value={a.followUpAt ? toDateInput(new Date(a.followUpAt)) : ""}
                          onChange={(e) =>
                            track({ followUpAt: e.target.value || null }, e.target.value ? "Follow-up date saved." : "Follow-up cleared.")
                          }
                        />
                      </div>
                    )}
                  </Field>
                )}
              </>
            ) : (
              <p className="text-sm text-muted-foreground">
                This application hasn&apos;t gone out yet. Send it from the email, then track it here.
              </p>
            )}
          </div>
        </div>

        <div className="mt-5 flex flex-wrap gap-2 border-t border-line pt-4">
          {a.method === "email" && (
            <Button size="sm" icon={<FileText className="size-3.5" />} onClick={() => setEditorOpen(true)}>
              {a.status === "draft" || a.status === "failed" ? "Review and send the email" : "View the email"}
            </Button>
          )}
          {a.userJobId && (
            <ShadButton size="sm" variant="outline" asChild>
              <Link href={`/jobs/${a.userJobId}`}>Open the job</Link>
            </ShadButton>
          )}
          {(job.applyUrl ?? job.url) && (
            <ShadButton size="sm" variant="outline" asChild>
              <a href={(job.applyUrl ?? job.url)!} target="_blank" rel="noreferrer noopener">
                Posting <ExternalLink className="size-3.5" />
              </a>
            </ShadButton>
          )}
          {(a.method === "external" || a.status === "draft" || a.status === "failed") && (
            <Button
              size="sm"
              variant="ghost"
              className="ml-auto text-bad"
              icon={<Trash2 className="size-3.5" />}
              onClick={removeApplication}
            >
              Delete
            </Button>
          )}
        </div>
      </Card>

      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <div className="min-w-0 space-y-6">
          {data.replies.length > 0 && <RepliesSection replies={data.replies} />}
          <section aria-labelledby="timeline-h">
            <h2 id="timeline-h" className="mb-3 text-[15px] font-semibold">
              Timeline
            </h2>
            <Card className="p-5">
              <form onSubmit={addNote} className="mb-5">
                <label htmlFor="note" className="sr-only">
                  Add a note
                </label>
                <Textarea
                  id="note"
                  rows={3}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Add a note: a call, what they asked, what to prepare…"
                />
                <div className="mt-2 flex justify-end">
                  <Button type="submit" size="sm" variant="primary" loading={saving} disabled={!note.trim()}>
                    Add note
                  </Button>
                </div>
              </form>
              <ol className="relative space-y-4 border-l border-line pl-5">
                {[...data.events].reverse().map((ev) => {
                  const Icon = EVENT_ICON[ev.type];
                  return (
                    <li key={ev.id} className="relative">
                      <span className="absolute top-0.5 -left-[29px] grid size-[18px] place-items-center rounded-full border border-line bg-card">
                        <Icon className="size-2.5 text-muted-foreground" />
                      </span>
                      <div className={clsx("text-sm", ev.type === "note" ? "whitespace-pre-wrap text-ink" : "text-ink-2")}>{ev.body}</div>
                      <div className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
                        <time dateTime={ev.createdAt} title={new Date(ev.createdAt).toLocaleString()}>
                          {timeAgo(ev.createdAt)}
                        </time>
                        {ev.type === "note" && (
                          <ShadButton
                            variant="link"
                            size="sm"
                            className="h-auto p-0 text-xs text-muted-foreground hover:text-bad"
                            onClick={() => removeNote(ev)}
                          >
                            Delete
                          </ShadButton>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ol>
            </Card>
          </section>
        </div>

        <aside className="space-y-6">
          <InterviewsCard items={data.interviews} canAdd={!!a.stage} onAdd={() => setInterviewOpen(true)} onChanged={() => mutate()} />
          <ContactsCard items={data.contacts} onAdd={() => setContactOpen(true)} onChanged={() => mutate()} />
        </aside>
      </div>

      <ApplicationEditor
        application={a}
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        onChanged={() => mutate()}
        jobLabel={`${job.title} at ${job.company}`}
      />
      <InterviewModal applicationId={id} open={interviewOpen} onClose={() => setInterviewOpen(false)} onSaved={() => mutate()} />
      <ContactModal
        applicationId={id}
        company={job.company}
        open={contactOpen}
        onClose={() => setContactOpen(false)}
        onSaved={() => mutate()}
      />
    </div>
  );
}

const REPLY_LABEL: Record<MailReply["kind"], string> = { reply: "Reply", auto_reply: "Automatic reply", bounce: "Not delivered" };

/** Emails from the company, found in the user's inbox. Long ones open on click. */
function RepliesSection({ replies }: { replies: MailReply[] }) {
  const [open, setOpen] = useState<string | null>(replies.find((r) => r.kind === "reply")?.id ?? null);
  return (
    <section aria-labelledby="replies-h">
      <h2 id="replies-h" className="mb-3 text-[15px] font-semibold">
        Replies <span className="font-normal text-muted-foreground">({replies.length})</span>
      </h2>
      <Card className="divide-y divide-line">
        {replies.map((r) => {
          const expanded = open === r.id;
          const Icon = r.kind === "bounce" ? MailWarning : MailOpen;
          return (
            <article key={r.id} className="p-4">
              <button
                type="button"
                className="flex w-full items-start gap-3 text-left"
                aria-expanded={expanded}
                onClick={() => setOpen(expanded ? null : r.id)}
              >
                <Icon
                  className={clsx(
                    "mt-0.5 size-4 shrink-0",
                    r.kind === "bounce" ? "text-bad" : r.kind === "reply" ? "text-signal" : "text-muted-foreground",
                  )}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-medium text-ink">{r.fromName || r.fromEmail}</span>
                    {!r.readAt && <Badge tone="signal">New</Badge>}
                    {r.kind !== "reply" && <Badge tone={r.kind === "bounce" ? "bad" : "neutral"}>{REPLY_LABEL[r.kind]}</Badge>}
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                    {r.fromName ? `${r.fromEmail} · ` : ""}
                    <time dateTime={r.receivedAt} title={new Date(r.receivedAt).toLocaleString()}>
                      {formatDateTime(r.receivedAt)}
                    </time>
                  </span>
                  {r.subject && <span className="mt-1 block truncate text-sm text-ink-2">{r.subject}</span>}
                  {!expanded && r.text && <span className="mt-1 line-clamp-2 block text-sm text-muted-foreground">{r.text}</span>}
                </span>
              </button>
              {expanded && (
                <div className="mt-3 ml-7 text-sm whitespace-pre-wrap break-words text-ink">{r.text || "This email has no text."}</div>
              )}
            </article>
          );
        })}
      </Card>
      <p className="mt-2 text-xs text-muted-foreground">
        Reply from your own email app. Applora shows these so you can track where each application stands.
      </p>
    </section>
  );
}

function InterviewsCard({
  items,
  canAdd,
  onAdd,
  onChanged,
}: {
  items: Interview[];
  canAdd: boolean;
  onAdd: () => void;
  onChanged: () => void;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  async function remove(i: Interview) {
    if (!(await confirm({ title: "Delete this interview?", confirmLabel: "Delete interview", destructive: true }))) return;
    await api(`/interviews/${i.id}`, { method: "DELETE" }).catch((e) => toast("bad", errorMessage(e)));
    onChanged();
  }
  return (
    <Card className="p-5">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-[15px] font-semibold">Interviews</h2>
        {canAdd && (
          <Button size="sm" icon={<CalendarPlus className="size-3.5" />} onClick={onAdd}>
            Add
          </Button>
        )}
      </div>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {canAdd ? "None scheduled yet." : "Interviews can be added once the application is out."}
        </p>
      ) : (
        <ul className="space-y-3">
          {items.map((i) => {
            const past = new Date(i.startsAt).getTime() < Date.now();
            return (
              <li key={i.id} className={clsx("rounded-lg border border-line p-3", past && "opacity-70")}>
                <div className="text-sm font-medium text-ink">{formatDateTime(i.startsAt)}</div>
                <div className="mt-0.5 text-xs text-muted-foreground">
                  {INTERVIEW_KIND_LABEL[i.kind]} · {i.durationMinutes} min{i.withWhom ? ` · ${i.withWhom}` : ""}
                </div>
                {i.location && (
                  <div className="mt-1 truncate text-xs">
                    {/^https?:\/\//.test(i.location) ? (
                      <a href={i.location} target="_blank" rel="noreferrer noopener" className="text-signal-dark hover:underline">
                        {i.location}
                      </a>
                    ) : (
                      i.location
                    )}
                  </div>
                )}
                {i.notes && <p className="mt-1.5 text-xs whitespace-pre-wrap text-ink-2">{i.notes}</p>}
                <div className="mt-2 flex gap-3 text-xs">
                  <a href={`/api/interviews/${i.id}/calendar.ics`} className="text-signal-dark hover:underline">
                    Add to calendar
                  </a>
                  <ShadButton
                    variant="link"
                    size="sm"
                    className="h-auto p-0 text-xs text-muted-foreground hover:text-bad"
                    onClick={() => remove(i)}
                  >
                    Delete
                  </ShadButton>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

function ContactsCard({ items, onAdd, onChanged }: { items: Contact[]; onAdd: () => void; onChanged: () => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  async function remove(c: Contact) {
    if (!(await confirm({ title: `Delete ${c.name}?`, confirmLabel: "Delete contact", destructive: true }))) return;
    await api(`/contacts/${c.id}`, { method: "DELETE" }).catch((e) => toast("bad", errorMessage(e)));
    onChanged();
  }
  return (
    <Card className="p-5">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-[15px] font-semibold">People</h2>
        <Button size="sm" icon={<UserPlus className="size-3.5" />} onClick={onAdd}>
          Add
        </Button>
      </div>
      {items.length === 0 ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Users className="size-4" /> No recruiters or contacts saved for this company.
        </p>
      ) : (
        <ul className="divide-y divide-line">
          {items.map((c) => (
            <ContactRow key={c.id} c={c} onRemove={() => remove(c)} />
          ))}
        </ul>
      )}
    </Card>
  );
}

const defaultStart = () => {
  const d = new Date(Date.now() + 86_400_000);
  d.setHours(10, 0, 0, 0);
  return `${toDateInput(d)}T10:00`;
};

function InterviewModal({
  applicationId,
  open,
  onClose,
  onSaved,
}: {
  applicationId: string;
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [form, setForm] = useState({
    startsAt: defaultStart(),
    durationMinutes: "60",
    kind: "video" as InterviewKind,
    location: "",
    withWhom: "",
    notes: "",
  });
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api(`/applications/${applicationId}/interviews`, {
        body: {
          // The input is local time; the server stores an exact moment.
          startsAt: new Date(form.startsAt).toISOString(),
          durationMinutes: Number(form.durationMinutes),
          kind: form.kind,
          location: form.location || null,
          withWhom: form.withWhom || null,
          notes: form.notes,
        },
      });
      toast("good", "Interview saved.");
      onSaved();
      onClose();
      setForm({ startsAt: defaultStart(), durationMinutes: "60", kind: "video", location: "", withWhom: "", notes: "" });
    } catch (err) {
      toast("bad", errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add an interview"
      description="It shows on your dashboard, you get a reminder email the day before, and you can add it to your calendar."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="interview-form" loading={busy}>
            Save interview
          </Button>
        </>
      }
    >
      <form id="interview-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        <Field label="Date and time">
          {(fid) => <Input id={fid} type="datetime-local" required value={form.startsAt} onChange={set("startsAt")} />}
        </Field>
        <Field label="Length">
          {(fid) => (
            <Select id={fid} value={form.durationMinutes} onChange={set("durationMinutes")}>
              {[15, 30, 45, 60, 90, 120, 180].map((m) => (
                <option key={m} value={m}>
                  {m < 60 ? `${m} minutes` : `${m / 60} hour${m === 60 ? "" : "s"}`}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Type">
          {(fid) => (
            <Select id={fid} value={form.kind} onChange={set("kind")}>
              {(Object.keys(INTERVIEW_KIND_LABEL) as InterviewKind[]).map((k) => (
                <option key={k} value={k}>
                  {INTERVIEW_KIND_LABEL[k]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="With" hint="Optional.">
          {(fid) => <Input id={fid} value={form.withWhom} onChange={set("withWhom")} placeholder="Name and role" />}
        </Field>
        <div className="sm:col-span-2">
          <Field label="Where" hint="A meeting link, an address or a phone number.">
            {(fid) => <Input id={fid} value={form.location} onChange={set("location")} />}
          </Field>
        </div>
        <div className="sm:col-span-2">
          <Field label="Notes" hint="Optional. What to prepare, who to ask for.">
            {(fid) => <Textarea id={fid} rows={3} value={form.notes} onChange={set("notes")} />}
          </Field>
        </div>
      </form>
    </Modal>
  );
}
