"use client";

import {
  ArrowRight,
  BellRing,
  BriefcaseBusiness,
  CalendarClock,
  CheckCircle2,
  Circle,
  FileText,
  Inbox,
  MailOpen,
  Plug,
  Send,
  Sparkles,
  Target,
} from "lucide-react";
import Link from "next/link";
import useSWR from "swr";
import { JobCard } from "@/components/JobCard";
import { Badge, Button, Card, Empty, LoadError, PageHeader, Skeleton } from "@/components/kit";
import { fetcher } from "@/lib/api";
import {
  DELIVERY_LABEL,
  DELIVERY_TONE,
  followUpInfo,
  formatDateTime,
  INTERVIEW_KIND_LABEL,
  OPEN_STAGES,
  STAGE_LABEL,
  STAGE_TONE,
  timeAgo,
} from "@/lib/format";
import { useMe } from "@/lib/hooks";
import type { Connections, Dashboard } from "@/lib/types";

export default function DashboardPage() {
  const { data: me } = useMe();
  const { data, error, mutate } = useSWR<Dashboard>("/dashboard", fetcher);
  const { data: conn } = useSWR<Connections>("/connections", fetcher);
  const first = me?.user.name.split(" ")[0] ?? "";

  const steps = [
    { done: (me?.usage.roles ?? 0) > 0, label: "Add the job roles you want", href: "/roles", icon: Target },
    { done: (me?.usage.resumes ?? 0) > 0, label: "Upload your CV", href: "/resumes", icon: FileText },
    { done: (conn?.mailAccounts.length ?? 0) > 0, label: "Connect the mailbox you apply from", href: "/connections", icon: Plug },
  ];
  const setupDone = steps.every((s) => s.done);

  const stats = data
    ? [
        { label: "New matches", value: data.jobs.fresh, icon: BriefcaseBusiness, href: "/jobs?status=new" },
        { label: "Strong matches", value: data.jobs.strong, icon: Sparkles, href: "/jobs?minScore=75" },
        { label: "Drafts to approve", value: data.applications.draft ?? 0, icon: Inbox, href: "/applications?view=outbox" },
        {
          label: "Applications in progress",
          value: OPEN_STAGES.reduce((n, st) => n + (data.pipeline[st] ?? 0), 0),
          icon: Send,
          href: "/applications",
        },
      ]
    : [];

  return (
    <div>
      <PageHeader
        title={`Good to see you, ${first}`}
        description="Here's what Applora found for your roles and where your applications stand."
      />

      {!setupDone && conn && (
        <Card className="mb-6 p-5">
          <h2 className="mb-3 text-[15px] font-semibold">Finish setting up</h2>
          <div className="grid gap-2 sm:grid-cols-3">
            {steps.map((s) => (
              <Link
                key={s.label}
                href={s.href}
                className="flex items-center gap-3 rounded-lg border border-line px-3 py-3 text-sm hover:bg-paper"
              >
                {s.done ? <CheckCircle2 className="size-5 text-good" /> : <Circle className="size-5 text-line-strong" />}
                <span className={s.done ? "text-muted-foreground line-through" : "font-medium text-ink"}>{s.label}</span>
              </Link>
            ))}
          </div>
        </Card>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {data
          ? stats.map((s) => (
              <Link key={s.label} href={s.href}>
                <Card className="p-4 transition-shadow hover:shadow-md">
                  <s.icon className="mb-3 size-5 text-signal" />
                  <div className="font-display text-[38px] leading-none">{s.value}</div>
                  <div className="mt-1.5 text-[13px] text-muted-foreground">{s.label}</div>
                </Card>
              </Link>
            ))
          : [0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[120px]" />)}
      </div>

      {data && Object.keys(data.pipeline).length > 0 && (
        <Link href="/applications" className="mt-3 block">
          <Card className="flex flex-wrap items-center gap-x-6 gap-y-2 px-5 py-3.5 text-sm transition-shadow hover:shadow-md">
            <span className="font-semibold text-ink">Pipeline</span>
            {OPEN_STAGES.map((st) => (
              <span key={st} className="text-muted-foreground">
                {STAGE_LABEL[st]} <span className="font-semibold text-ink">{data.pipeline[st] ?? 0}</span>
              </span>
            ))}
            {data.responseRate !== null && (
              <span className="ml-auto text-muted-foreground">
                Heard back from <span className="font-semibold text-ink">{data.responseRate}%</span>
              </span>
            )}
          </Card>
        </Link>
      )}

      <div className="mt-8 grid gap-8 lg:grid-cols-[1fr_340px]">
        <section>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-[15px] font-semibold">Top new matches</h2>
            <Link href="/jobs" className="inline-flex items-center gap-1 text-sm text-signal-dark hover:underline">
              All jobs <ArrowRight className="size-3.5" />
            </Link>
          </div>
          <div className="space-y-3">
            {!data && error ? (
              <LoadError error={error} onRetry={() => mutate()} />
            ) : !data ? (
              [0, 1, 2].map((i) => <Skeleton key={i} className="h-28" />)
            ) : data.topJobs.length ? (
              data.topJobs.map((j) => <JobCard key={j.id} row={j} />)
            ) : (
              <Empty
                icon={<BriefcaseBusiness className="size-5" />}
                title="No new matches yet"
                description="Add a role and run a search, or import a hiring post you found on social media."
                action={
                  <Link href="/roles">
                    <Button variant="primary">Add a role</Button>
                  </Link>
                }
              />
            )}
          </div>
        </section>

        <aside className="space-y-6">
          {data && data.newReplies.length > 0 && (
            <Card className="border-signal/40 p-5">
              <h2 className="mb-3 flex items-center gap-2 text-[15px] font-semibold">
                <MailOpen className="size-4 text-signal" /> New replies
              </h2>
              <ul className="space-y-3">
                {data.newReplies.map((r) => (
                  <li key={r.id}>
                    <Link href={`/applications/${r.applicationId}`} className="group block">
                      <span className="block truncate text-sm font-medium group-hover:underline">
                        {r.kind === "bounce" ? `Email to ${r.job.company} bounced` : `${r.fromName || r.fromEmail} at ${r.job.company}`}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {r.kind === "auto_reply" ? "Automatic reply · " : ""}
                        {r.subject || r.job.title} · {timeAgo(r.receivedAt)}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          {data && (data.followUps.length > 0 || data.upcomingInterviews.length > 0) && (
            <Card className="p-5">
              <h2 className="mb-3 text-[15px] font-semibold">Coming up</h2>
              <ul className="space-y-3">
                {data.upcomingInterviews.map((i) => (
                  <li key={i.id}>
                    <Link href={`/applications/${i.applicationId}`} className="group flex gap-3">
                      <CalendarClock className="mt-0.5 size-4 shrink-0 text-signal" />
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium group-hover:underline">Interview at {i.job.company}</span>
                        <span className="block text-xs text-muted-foreground">
                          {formatDateTime(i.startsAt)} · {INTERVIEW_KIND_LABEL[i.kind]}
                        </span>
                      </span>
                    </Link>
                  </li>
                ))}
                {data.followUps.map((f) => {
                  const info = followUpInfo(f.followUpAt);
                  return (
                    <li key={f.id}>
                      <Link href={`/applications/${f.id}`} className="group flex gap-3">
                        <BellRing className={`mt-0.5 size-4 shrink-0 ${info?.due ? "text-warn" : "text-muted-foreground"}`} />
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium group-hover:underline">Follow up with {f.job.company}</span>
                          <span className="block text-xs text-muted-foreground">
                            {f.job.title} · {info?.label.replace(/^Follow up:? ?/i, "") || "today"}
                          </span>
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}

          <Card className="p-5">
            <h2 className="mb-3 text-[15px] font-semibold">Recent applications</h2>
            {!data && error ? (
              <p className="text-sm text-muted-foreground">Couldn't load.</p>
            ) : !data ? (
              <Skeleton className="h-32" />
            ) : data.recentApplications.length ? (
              <ul className="divide-y divide-line">
                {data.recentApplications.map((a) => (
                  <li key={a.id}>
                    <Link href={a.stage ? `/applications/${a.id}` : "/applications?view=outbox"} className="block py-2.5 hover:bg-paper/60">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-medium">{a.job.company}</span>
                        {a.stage ? (
                          <Badge tone={STAGE_TONE[a.stage]}>{STAGE_LABEL[a.stage]}</Badge>
                        ) : (
                          <Badge tone={DELIVERY_TONE[a.status]}>{DELIVERY_LABEL[a.status]}</Badge>
                        )}
                      </div>
                      <div className="mt-0.5 truncate text-xs text-muted-foreground">
                        {a.job.title} · {timeAgo(a.sentAt ?? a.updatedAt)}
                        {a.origin === "auto" ? " · auto" : ""}
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">Nothing sent yet.</p>
            )}
            <Link href="/applications" className="mt-3 inline-flex items-center gap-1 text-sm text-signal-dark hover:underline">
              Open applications <ArrowRight className="size-3.5" />
            </Link>
          </Card>

          <Card className="p-5">
            <h2 className="mb-3 text-[15px] font-semibold">Your roles</h2>
            {data?.roles.length ? (
              <ul className="space-y-2.5">
                {data.roles.map((r) => (
                  <li key={r.id} className="flex items-center justify-between gap-2 text-sm">
                    <span className="truncate font-medium">{r.title}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {r.lastSearchedAt ? `searched ${timeAgo(r.lastSearchedAt)}` : "not searched yet"}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">No roles yet.</p>
            )}
            <Link href="/roles" className="mt-3 inline-flex items-center gap-1 text-sm text-signal-dark hover:underline">
              Manage roles <ArrowRight className="size-3.5" />
            </Link>
          </Card>
        </aside>
      </div>
    </div>
  );
}
