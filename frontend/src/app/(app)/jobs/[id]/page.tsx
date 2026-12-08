"use client";

import { ArrowLeft, Bookmark, BookmarkCheck, CheckCircle2, ExternalLink, EyeOff, Mail, MapPin, Send } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import useSWR from "swr";
import { ApplicationEditor } from "@/components/ApplicationEditor";
import { DeadlineBadge, SalaryChip } from "@/components/JobCard";
import { ResearchPanel } from "@/components/ResearchPanel";
import { ScoreRing } from "@/components/ScoreRing";
import { useConfirm } from "@/components/confirm";
import { useToast } from "@/components/Toast";
import { Button as ShadButton } from "@/components/ui/button";
import { Badge, Button, Card, Field, Input, LoadError, Modal, Skeleton } from "@/components/kit";
import { api, ApiError, errorMessage, fetcher } from "@/lib/api";
import { deadlineInfo, DELIVERY_LABEL, DELIVERY_TONE, scoreTone, SOURCE_LABEL, STAGE_LABEL, STAGE_TONE, timeAgo } from "@/lib/format";
import type { Application, JobDetail } from "@/lib/types";

export default function JobDetailPage() {
  const { id } = useParams<{ id: string }>();
  const toast = useToast();
  const confirm = useConfirm();
  const router = useRouter();
  const { data, mutate, error } = useSWR<JobDetail>(`/jobs/${id}`, fetcher, {
    refreshInterval: (d) => (d?.application && ["queued", "sending"].includes(d.application.status) ? 2500 : 0),
  });
  const [editorOpen, setEditorOpen] = useState(false);
  const [draft, setDraft] = useState<Application | null>(null);
  const [askEmail, setAskEmail] = useState(false);
  const [toEmail, setToEmail] = useState("");
  const [busy, setBusy] = useState(false);

  if (error instanceof ApiError && error.status === 404) {
    return <p className="text-muted-foreground">This job doesn&apos;t exist or was removed.</p>;
  }
  if (!data && error) return <LoadError error={error} onRetry={() => mutate()} />;
  if (!data) return <Skeleton className="h-96" />;
  const j = data.job;
  const tone = scoreTone(data.matchScore);
  const deadline = deadlineInfo(j.deadline);

  async function createDraft(email?: string) {
    setBusy(true);
    try {
      const res = await api<{ application: Application }>("/applications", { body: { userJobId: id, toEmail: email ?? null } });
      setDraft(res.application);
      setAskEmail(false);
      setEditorOpen(true);
      await mutate();
    } catch (err) {
      toast("bad", errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  /** For applications made on the company's site, by phone or in person, so they're tracked with the rest. */
  async function markApplied() {
    const ok = await confirm({
      title: "Mark this job as applied?",
      description:
        app?.status === "draft"
          ? "Your unsent draft is kept as the record. Applora won't email anyone."
          : "It goes on your applications board, with a reminder to follow up in a week.",
      confirmLabel: "Mark as applied",
    });
    if (!ok) return;
    setBusy(true);
    try {
      const res = await api<{ application: Application }>(`/jobs/${id}/applied`, { body: {} });
      toast("good", "Added to your applications.");
      await mutate();
      router.push(`/applications/${res.application.id}`);
    } catch (err) {
      toast("bad", errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function setStatus(status: JobDetail["status"]) {
    await api(`/jobs/${id}`, { method: "PATCH", body: { status } }).catch((e) => toast("bad", errorMessage(e)));
    await mutate();
  }

  const app = data.application;

  return (
    <div>
      <Link href="/jobs" className="mb-5 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-ink">
        <ArrowLeft className="size-4" /> Back to jobs
      </Link>

      <div className="grid gap-6 lg:grid-cols-[1fr_330px]">
        <div className="space-y-6">
          <Card className="p-6">
            <div className="flex flex-wrap items-start gap-4">
              <div className="min-w-0 flex-1">
                <div className="mb-2 flex flex-wrap gap-2">
                  <Badge>{j.via ? `via ${j.via}` : SOURCE_LABEL[j.source]}</Badge>
                  {j.remote && <Badge tone="info">Remote</Badge>}
                  {data.role && <Badge tone="signal">For: {data.role.title}</Badge>}
                  <DeadlineBadge deadline={j.deadline} />
                </div>
                <h1 className="font-display text-[32px] leading-tight tracking-tight">{j.title}</h1>
                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
                  <span className="font-medium text-ink-2">{j.company}</span>
                  {j.location && (
                    <span className="inline-flex items-center gap-1">
                      <MapPin className="size-4" /> {j.location}
                    </span>
                  )}
                  {j.postedAt && <span>Posted {timeAgo(j.postedAt)}</span>}
                </div>
              </div>
              <div className="flex items-center gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  icon={data.status === "saved" ? <BookmarkCheck className="size-4 text-signal" /> : <Bookmark className="size-4" />}
                  onClick={() => setStatus(data.status === "saved" ? "new" : "saved")}
                >
                  {data.status === "saved" ? "Saved" : "Save"}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<EyeOff className="size-4" />}
                  onClick={() => setStatus(data.status === "hidden" ? "new" : "hidden")}
                >
                  {data.status === "hidden" ? "Unhide" : "Hide"}
                </Button>
              </div>
            </div>
          </Card>

          <ResearchPanel userJobId={id} initial={data.research} company={j.company} />

          <Card className="p-6">
            <h2 className="mb-3 text-[15px] font-semibold">Job description</h2>
            <div className="text-[14.5px] leading-relaxed whitespace-pre-wrap text-ink-2">
              {j.description || "The source didn't include a description."}
            </div>
          </Card>
        </div>

        <aside className="space-y-4 lg:sticky lg:top-8 lg:self-start">
          <Card className="p-5">
            <div className="flex items-center gap-4">
              <ScoreRing score={data.matchScore} size={64} />
              <div>
                <div className={`text-[15px] font-semibold ${tone.text}`}>{tone.label}</div>
                <div className="text-xs text-muted-foreground">Based on your role and CV</div>
              </div>
            </div>
            {data.matchReasons.length > 0 && (
              <ul className="mt-4 space-y-1.5 text-sm text-ink-2">
                {data.matchReasons.map((r) => (
                  <li key={r} className={r.includes("below") ? "text-bad" : ""}>
                    • {r}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card className="p-5">
            <div className="mb-1 text-[12px] font-semibold tracking-wide text-faint uppercase">Salary</div>
            <SalaryChip salary={j.salary} estimated={j.salaryEstimated} />
            {j.salaryEstimated && (
              <p className="mt-1.5 text-xs text-muted-foreground">
                The employer didn&apos;t post pay. This range is Adzuna&apos;s estimate.
              </p>
            )}
          </Card>

          <Card className="space-y-3 p-5">
            <div className="text-[12px] font-semibold tracking-wide text-faint uppercase">Apply</div>
            {deadline && (
              <p className={`text-sm ${deadline.closed ? "text-bad" : deadline.tone === "neutral" ? "text-ink-2" : "text-warn"}`}>
                {deadline.closed ? "The deadline in this post has passed." : `${deadline.label}.`}
              </p>
            )}
            {app ? (
              <>
                <div className="flex items-center justify-between">
                  <span className="text-sm">Your application</span>
                  {app.stage ? (
                    <Badge tone={STAGE_TONE[app.stage]}>{STAGE_LABEL[app.stage]}</Badge>
                  ) : (
                    <Badge tone={DELIVERY_TONE[app.status]}>{DELIVERY_LABEL[app.status]}</Badge>
                  )}
                </div>
                {app.status === "failed" && app.error && <p className="text-xs text-bad">{app.error}</p>}
                {app.stage ? (
                  <ShadButton className="w-full" variant="outline" asChild>
                    <Link href={`/applications/${app.id}`}>Track this application</Link>
                  </ShadButton>
                ) : (
                  <Button
                    className="w-full"
                    variant="primary"
                    onClick={() => {
                      setDraft(app);
                      setEditorOpen(true);
                    }}
                  >
                    {app.status === "failed" ? "Fix and resend" : app.status === "draft" ? "Review and send" : "View email"}
                  </Button>
                )}
              </>
            ) : (
              <>
                {j.applyEmail ? (
                  <p className="flex items-center gap-1.5 text-sm text-good">
                    <Mail className="size-4" /> {j.applyEmail}
                  </p>
                ) : (
                  <p className="text-sm text-muted-foreground">This posting has no application email.</p>
                )}
                <Button
                  className="w-full"
                  variant="primary"
                  icon={<Send className="size-4" />}
                  loading={busy}
                  onClick={() => (j.applyEmail ? createDraft() : setAskEmail(true))}
                >
                  Apply by email
                </Button>
              </>
            )}
            {j.applyUrl && (
              <ShadButton className="w-full" variant="outline" asChild>
                <a href={j.applyUrl} target="_blank" rel="noreferrer noopener">
                  <ExternalLink className="size-4" /> Apply on their site
                </a>
              </ShadButton>
            )}
            {(!app || (!app.stage && (app.status === "draft" || app.status === "failed"))) && (
              <ShadButton
                variant="link"
                className="h-auto w-full p-0 text-[13px] text-muted-foreground hover:text-ink"
                onClick={markApplied}
                disabled={busy}
              >
                <CheckCircle2 className="size-4" /> I applied another way
              </ShadButton>
            )}
          </Card>
        </aside>
      </div>

      <Modal
        open={askEmail}
        onClose={() => setAskEmail(false)}
        title="Who should receive it?"
        description="This posting doesn't list an email. If you know the recruiter's address, add it here."
        footer={
          <>
            <Button variant="ghost" onClick={() => setAskEmail(false)}>
              Cancel
            </Button>
            <Button variant="primary" loading={busy} disabled={!toEmail.includes("@")} onClick={() => createDraft(toEmail)}>
              Write draft
            </Button>
          </>
        }
      >
        <Field label="Recipient email">
          {(fid) => (
            <Input
              id={fid}
              type="email"
              value={toEmail}
              onChange={(e) => setToEmail(e.target.value)}
              placeholder="recruiter@company.com"
              autoFocus
            />
          )}
        </Field>
      </Modal>

      <ApplicationEditor
        application={draft}
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        onChanged={() => mutate()}
        jobLabel={`${j.title} at ${j.company}`}
      />
    </div>
  );
}
