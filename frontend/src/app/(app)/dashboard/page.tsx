"use client";

import clsx from "clsx";
import {
  ArrowUpRight,
  BellRing,
  BriefcaseBusiness,
  CalendarClock,
  CheckSquare2,
  FileText,
  Inbox,
  MailOpen,
  Plug,
  Send,
  Sparkles,
  Square,
  Target,
} from "lucide-react";
import Link from "next/link";
import useSWR from "swr";
import { DeliveryPill, STAGE_STYLE, StagePill } from "@/components/applications/StagePill";
import { Button, Empty, LoadError, Skeleton } from "@/components/kit";
import { fetcher } from "@/lib/api";
import { followUpInfo, formatDateTime, INTERVIEW_KIND_LABEL, OPEN_STAGES, scoreTone, STAGE_LABEL, timeAgo } from "@/lib/format";
import { useMe } from "@/lib/hooks";
import type { Connections, Dashboard, JobRow } from "@/lib/types";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "a, b and c" */
const joinList = (parts: string[]) => (parts.length < 2 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`);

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

  const drafts = data?.applications.draft ?? 0;
  const dueFollowUps = data?.followUps.filter((f) => followUpInfo(f.followUpAt)?.due) ?? [];
  const inProgress = data ? OPEN_STAGES.reduce((n, st) => n + (data.pipeline[st] ?? 0), 0) : 0;
  const needs = data
    ? [
        data.newReplies.length && plural(data.newReplies.length, "new reply", "new replies"),
        data.upcomingInterviews.length && plural(data.upcomingInterviews.length, "interview") + " coming up",
        dueFollowUps.length && plural(dueFollowUps.length, "follow-up") + " due",
        drafts && plural(drafts, "draft") + " to approve",
      ].filter((p): p is string => Boolean(p))
    : [];

  return (
    <div>
      <header className="mb-6">
        <p className="mb-1 text-[13px] text-muted-foreground" suppressHydrationWarning>
          {new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}
        </p>
        <h1 className="font-display text-[40px] leading-[1.05] tracking-tight text-ink">
          {first ? `Good to see you, ${first}` : "Welcome back"}
        </h1>
        {data && (
          <p className="mt-2 text-[15px] text-ink-2">
            {needs.length ? `You have ${joinList(needs)}.` : "Nothing needs you right now."}
            {data.jobs.fresh > 0 && <> {plural(data.jobs.fresh, "new match", "new matches")} are waiting in Jobs.</>}
          </p>
        )}
      </header>

      {/* Page properties, the way Notion lists them under a title: label on the left, value on the right. */}
      <dl className="mb-8 grid max-w-2xl grid-cols-1 gap-x-10 sm:grid-cols-2">
        {[
          { label: "New matches", value: data?.jobs.fresh, href: "/jobs?status=new", icon: BriefcaseBusiness },
          { label: "Strong matches", value: data?.jobs.strong, href: "/jobs?minScore=75", icon: Sparkles },
          { label: "Drafts to approve", value: data ? drafts : undefined, href: "/applications?view=outbox", icon: Inbox },
          { label: "In progress", value: data ? inProgress : undefined, href: "/applications", icon: Send },
        ].map((p) => (
          <Link
            key={p.label}
            href={p.href}
            className="group -mx-2 flex h-9 items-center gap-2 rounded-md px-2 text-[14px] hover:bg-black/[0.04]"
          >
            <dt className="flex w-40 items-center gap-2 text-muted-foreground">
              <p.icon className="size-4 text-faint" /> {p.label}
            </dt>
            <dd className="flex-1 font-medium text-ink tabular-nums">
              {p.value ?? <span className="inline-block h-3 w-6 animate-pulse rounded bg-line" />}
            </dd>
            <ArrowUpRight className="size-3.5 text-faint opacity-0 group-hover:opacity-100" />
          </Link>
        ))}
      </dl>

      {!setupDone && conn && (
        <div className="mb-8 rounded-lg bg-[#f1efe9] p-4">
          <p className="mb-2 text-[14px] font-medium text-ink">Finish setting up so Applora can search and apply for you</p>
          <ul>
            {steps.map((s) => (
              <li key={s.label}>
                <Link href={s.href} className="-mx-1.5 flex h-8 items-center gap-2 rounded-md px-1.5 text-[14px] hover:bg-black/[0.04]">
                  {s.done ? <CheckSquare2 className="size-4 text-good" /> : <Square className="size-4 text-faint" />}
                  <span className={s.done ? "text-muted-foreground line-through" : "text-ink"}>{s.label}</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}

      {!data && error ? (
        <LoadError error={error} onRetry={() => mutate()} />
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-10 lg:grid-cols-[minmax(0,1fr)_300px]">
          <div className="min-w-0 space-y-10">
            <Section title="Needs you">
              {!data ? (
                <Skeleton className="h-28" />
              ) : (
                <ul>
                  {data.newReplies.map((r) => (
                    <TodoRow
                      key={r.id}
                      href={`/applications/${r.applicationId}`}
                      icon={<MailOpen className="size-4 text-signal" />}
                      title={
                        r.kind === "bounce"
                          ? `Email to ${r.job.company} bounced`
                          : `${r.fromName || r.fromEmail} replied about ${r.job.company}`
                      }
                      meta={r.kind === "auto_reply" ? `Automatic reply, ${timeAgo(r.receivedAt)}` : timeAgo(r.receivedAt)}
                      strong
                    />
                  ))}
                  {data.upcomingInterviews.map((i) => (
                    <TodoRow
                      key={i.id}
                      href={`/applications/${i.applicationId}`}
                      icon={<CalendarClock className="size-4 text-[#d9822b]" />}
                      title={`Interview at ${i.job.company}`}
                      meta={`${formatDateTime(i.startsAt)}, ${INTERVIEW_KIND_LABEL[i.kind].toLowerCase()}`}
                    />
                  ))}
                  {data.followUps.map((f) => {
                    const info = followUpInfo(f.followUpAt);
                    return (
                      <TodoRow
                        key={f.id}
                        href={`/applications/${f.id}`}
                        icon={
                          <BellRing
                            className={clsx("size-4", info?.tone === "bad" ? "text-bad" : info?.due ? "text-warn" : "text-faint")}
                          />
                        }
                        title={`Follow up with ${f.job.company}`}
                        meta={info?.label.replace(/^Follow up:? ?/i, "").replace(/^./, (c) => c.toUpperCase()) ?? ""}
                        metaTone={info?.tone === "bad" ? "bad" : info?.due ? "warn" : undefined}
                      />
                    );
                  })}
                  {drafts > 0 && (
                    <TodoRow
                      href="/applications?view=outbox"
                      icon={<Inbox className="size-4 text-faint" />}
                      title={`${plural(drafts, "draft")} waiting for your approval`}
                      meta="Outbox"
                    />
                  )}
                  {needs.length === 0 && data.followUps.length === 0 && (
                    <li className="py-2 text-[14px] text-muted-foreground">
                      You&apos;re all caught up. New replies, interviews and follow-ups show up here.
                    </li>
                  )}
                </ul>
              )}
            </Section>

            <Section
              title="Pipeline"
              action={
                data?.responseRate != null ? (
                  <span className="text-[13px] text-muted-foreground">
                    Heard back from <span className="font-medium text-ink">{data.responseRate}%</span>
                  </span>
                ) : undefined
              }
            >
              {!data ? <Skeleton className="h-16" /> : <Pipeline pipeline={data.pipeline} />}
            </Section>

            <Section title="Top new matches" action={<SectionLink href="/jobs">All jobs</SectionLink>}>
              {!data ? (
                <Skeleton className="h-48" />
              ) : data.topJobs.length ? (
                <MatchesTable rows={data.topJobs} />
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
            </Section>
          </div>

          <aside className="space-y-10">
            <Section title="Recent applications" action={<SectionLink href="/applications">Open</SectionLink>}>
              {!data ? (
                <Skeleton className="h-40" />
              ) : data.recentApplications.length ? (
                <ul>
                  {data.recentApplications.map((a) => (
                    <li key={a.id}>
                      <Link
                        href={a.stage ? `/applications/${a.id}` : "/applications?view=outbox"}
                        className="-mx-2 flex items-start gap-3 rounded-md px-2 py-2 hover:bg-black/[0.04]"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[14px] font-medium text-ink">{a.job.company}</span>
                          <span className="block truncate text-[12.5px] text-muted-foreground">
                            {a.job.title}
                            {a.origin === "auto" ? ", by auto-apply" : ""}
                          </span>
                        </span>
                        {a.stage ? <StagePill stage={a.stage} /> : <DeliveryPill status={a.status} />}
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[14px] text-muted-foreground">Nothing sent yet.</p>
              )}
            </Section>

            <Section title="Your roles" action={<SectionLink href="/roles">Manage</SectionLink>}>
              {!data ? (
                <Skeleton className="h-20" />
              ) : data.roles.length ? (
                <ul>
                  {data.roles.map((r) => (
                    <li key={r.id}>
                      <Link
                        href={`/jobs?roleId=${r.id}`}
                        className="-mx-2 flex h-9 items-center justify-between gap-3 rounded-md px-2 text-[14px] hover:bg-black/[0.04]"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <span className={clsx("size-1.5 flex-none rounded-full", r.active ? "bg-good" : "bg-line-strong")} aria-hidden />
                          <span className={clsx("truncate", r.active ? "text-ink" : "text-muted-foreground")}>{r.title}</span>
                        </span>
                        <span className="flex-none text-[12.5px] text-faint">
                          {!r.active ? "Paused" : r.lastSearchedAt ? `Searched ${timeAgo(r.lastSearchedAt)}` : "Not searched yet"}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[14px] text-muted-foreground">No roles yet.</p>
              )}
            </Section>
          </aside>
        </div>
      )}
    </div>
  );
}

function Section({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section>
      <div className="mb-2 flex items-baseline justify-between gap-3 border-b border-line pb-2">
        <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function SectionLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} className="text-[13px] text-muted-foreground hover:text-ink">
      {children}
    </Link>
  );
}

function TodoRow({
  href,
  icon,
  title,
  meta,
  metaTone,
  strong,
}: {
  href: string;
  icon: React.ReactNode;
  title: string;
  meta: string;
  metaTone?: "bad" | "warn";
  strong?: boolean;
}) {
  return (
    <li>
      <Link
        href={href}
        className="-mx-2 flex min-h-10 flex-wrap items-center gap-x-3 gap-y-0.5 rounded-md px-2 py-1.5 hover:bg-black/[0.04]"
      >
        <span className="flex-none">{icon}</span>
        <span className={clsx("min-w-0 flex-1 truncate text-[14px]", strong ? "font-medium text-ink" : "text-ink")}>{title}</span>
        <span
          className={clsx(
            "basis-full pl-7 text-[13px] sm:basis-auto sm:flex-none sm:pl-0",
            metaTone === "bad" ? "font-medium text-bad" : metaTone === "warn" ? "font-medium text-warn" : "text-muted-foreground",
          )}
        >
          {meta}
        </span>
      </Link>
    </li>
  );
}

/** Open applications by stage: one bar split in the board's colors, then each stage with its count. */
function Pipeline({ pipeline }: { pipeline: Dashboard["pipeline"] }) {
  const total = OPEN_STAGES.reduce((n, s) => n + (pipeline[s] ?? 0), 0);
  return (
    <div className="pt-2">
      <div
        className="flex h-2.5 overflow-hidden rounded-full bg-[#efede8]"
        role="img"
        aria-label={OPEN_STAGES.map((s) => `${STAGE_LABEL[s]} ${pipeline[s] ?? 0}`).join(", ")}
      >
        {total > 0 &&
          OPEN_STAGES.filter((s) => (pipeline[s] ?? 0) > 0).map((s) => (
            <span
              key={s}
              className={clsx("h-full border-r-2 border-card last:border-r-0", STAGE_STYLE[s].dot.split(" ")[0])}
              style={{ width: `${((pipeline[s] ?? 0) / total) * 100}%` }}
            />
          ))}
      </div>
      <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2">
        {OPEN_STAGES.map((s) => (
          <Link key={s} href="/applications" className="inline-flex items-center gap-2 rounded-md hover:opacity-80">
            <StagePill stage={s} />
            <span className="text-[14px] font-medium text-ink tabular-nums">{pipeline[s] ?? 0}</span>
          </Link>
        ))}
        {total === 0 && <span className="text-[13px] text-muted-foreground">No open applications yet.</span>}
      </div>
    </div>
  );
}

/** The best new jobs as a compact table, like a Notion database view, instead of full job cards. */
function MatchesTable({ rows }: { rows: JobRow[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[600px] border-collapse text-left text-[14px]">
        <thead>
          <tr className="text-[12.5px] text-muted-foreground">
            <th className="h-8 w-14 pr-2 font-normal">Match</th>
            <th className="h-8 px-2 font-normal">Role</th>
            <th className="h-8 w-[22%] px-2 font-normal">Company</th>
            <th className="h-8 w-[14%] px-2 font-normal">Location</th>
            <th className="h-8 w-[24%] pl-2 font-normal">Pay</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const tone = scoreTone(r.matchScore);
            return (
              <tr key={r.id} className="group border-t border-line/70">
                <td className="py-2 pr-2">
                  <span
                    className={clsx(
                      "inline-flex h-[22px] min-w-8 items-center justify-center rounded-[5px] px-1.5 text-[12.5px] font-semibold tabular-nums",
                      tone.bg,
                      tone.text,
                    )}
                  >
                    {r.matchScore}
                  </span>
                </td>
                <td className="max-w-0 px-2 py-2">
                  <Link
                    href={`/jobs/${r.id}`}
                    className="block truncate font-medium text-ink group-hover:underline focus-visible:outline-2 focus-visible:outline-signal"
                  >
                    {r.job.title}
                  </Link>
                </td>
                <td className="max-w-0 px-2 py-2">
                  <span className="block truncate text-ink-2">{r.job.company}</span>
                </td>
                <td className="max-w-0 px-2 py-2">
                  <span className="block truncate text-muted-foreground">{r.job.remote ? "Remote" : (r.job.location ?? "—")}</span>
                </td>
                <td className="max-w-0 py-2 pl-2">
                  <span className="block truncate text-muted-foreground">
                    {r.job.salary ? `${r.job.salary}${r.job.salaryEstimated ? " (est.)" : ""}` : "—"}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
