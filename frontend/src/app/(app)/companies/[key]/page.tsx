"use client";

import clsx from "clsx";
import { ArrowLeft, Briefcase, Check, Copy, ExternalLink, Search, Send, UserPlus, Users } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import useSWR from "swr";
import { DeliveryPill, StagePill } from "@/components/applications/StagePill";
import { ContactModal, ContactRow } from "@/components/applications/Contacts";
import { Monogram, ScorePill } from "@/components/companies/bits";
import { useConfirm } from "@/components/confirm";
import { useJobEmails } from "@/components/RecipientPicker";
import { ResearchPanel } from "@/components/ResearchPanel";
import { useToast } from "@/components/Toast";
import { LoadError, Skeleton } from "@/components/kit";
import { api, ApiError, errorMessage, fetcher } from "@/lib/api";
import { deadlineInfo, EMAIL_KIND_LABEL, SOURCE_LABEL, timeAgo } from "@/lib/format";
import type { CompanyDetail, EmailFinderResult } from "@/lib/types";

type JobFilter = "all" | "open" | "applied";

export default function CompanyPage() {
  const { key } = useParams<{ key: string }>();
  const toast = useToast();
  const confirm = useConfirm();
  const { data, error, mutate } = useSWR<CompanyDetail>(`/companies/${encodeURIComponent(decodeURIComponent(key))}`, fetcher);
  const [adding, setAdding] = useState(false);
  const [filter, setFilter] = useState<JobFilter>("all");

  if (error instanceof ApiError && error.status === 404)
    return <p className="text-muted-foreground">There&apos;s nothing saved for this company.</p>;
  if (!data && error) return <LoadError error={error} onRetry={() => mutate()} />;
  if (!data) return <Skeleton className="h-96" />;

  const applied = data.jobs.filter((j) => j.application?.stage);
  // A draft hasn't gone out, so it counts as not applied yet.
  const notApplied = data.jobs.filter((j) => !j.application?.stage);
  const newJobs = data.jobs.filter((j) => j.status === "new").length;
  const best = [...data.jobs].sort((a, b) => b.matchScore - a.matchScore)[0];
  const furthest = applied.map((j) => j.application!.stage!).sort((a, b) => STAGE_RANK[b] - STAGE_RANK[a])[0];
  const shown = filter === "open" ? notApplied : filter === "applied" ? applied : data.jobs;

  return (
    <div>
      <Link href="/companies" className="mb-6 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-ink">
        <ArrowLeft className="size-4" /> All companies
      </Link>

      <header className="mb-6 flex items-start gap-4">
        <Monogram name={data.name} size={52} className="mt-1 rounded-lg" />
        <div className="min-w-0 flex-1">
          <h1 className="font-display text-[38px] leading-[1.05] tracking-tight text-ink">{data.name}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[14px] text-muted-foreground">
            {data.domain && (
              <a
                href={`https://${data.domain}`}
                target="_blank"
                rel="noreferrer noopener"
                className="inline-flex items-center gap-1 text-[14px] text-muted-foreground hover:text-ink"
              >
                {data.domain} <ExternalLink className="size-3.5" />
              </a>
            )}
            {data.lastActivity && <span className="text-faint">Active {timeAgo(data.lastActivity)}</span>}
          </div>
        </div>
      </header>

      {/* Page properties, Notion style: what you have here at a glance. */}
      <dl className="mb-10 grid max-w-3xl grid-cols-1 gap-x-10 sm:grid-cols-2">
        <Prop label="Jobs" icon={Briefcase}>
          {data.jobs.length}
          {newJobs > 0 && <span className="ml-2 text-[13px] font-medium text-signal-dark">{newJobs} new</span>}
        </Prop>
        <Prop label="Best match" icon={Search}>
          {best ? (
            <Link href={`/jobs/${best.userJobId}`} className="inline-flex min-w-0 items-center gap-2 hover:underline">
              <ScorePill score={best.matchScore} />
              <span className="truncate font-normal text-ink-2">{best.title}</span>
            </Link>
          ) : (
            <span className="text-faint">—</span>
          )}
        </Prop>
        <Prop label="Applications" icon={Send}>
          {applied.length}
          {furthest && <StagePill stage={furthest} className="ml-2" />}
        </Prop>
        <Prop label="People" icon={Users}>
          {data.contacts.length || <span className="text-faint">None saved</span>}
        </Prop>
      </dl>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-10 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-10">
          <section>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
              <h2 className="text-[15px] font-semibold text-ink">Jobs</h2>
              <div role="group" aria-label="Show" className="flex gap-1">
                {(
                  [
                    ["all", "All", data.jobs.length],
                    ["open", "Not applied", notApplied.length],
                    ["applied", "Applied", applied.length],
                  ] as const
                ).map(([id, label, n]) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={filter === id}
                    onClick={() => setFilter(id)}
                    className={clsx(
                      "inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[12.5px] focus-visible:outline-2 focus-visible:outline-signal",
                      filter === id ? "bg-ink text-white" : "text-ink-2 hover:bg-black/[0.05]",
                    )}
                  >
                    {label} <span className={filter === id ? "text-white/60" : "text-faint"}>{n}</span>
                  </button>
                ))}
              </div>
            </div>
            {shown.length === 0 ? (
              <p className="py-4 text-[14px] text-muted-foreground">
                {data.jobs.length === 0 ? "No jobs saved at this company yet." : "Nothing here with this filter."}
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] border-collapse text-left text-[14px]">
                  <thead>
                    <tr className="text-[12.5px] text-muted-foreground">
                      <th className="h-8 w-14 pr-2 font-normal">Match</th>
                      <th className="h-8 px-2 font-normal">Role</th>
                      <th className="h-8 w-[16%] px-2 font-normal">Where</th>
                      <th className="h-8 w-[20%] px-2 font-normal">Pay</th>
                      <th className="h-8 w-[16%] pl-2 font-normal">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((j) => {
                      const app = j.application;
                      const dl = deadlineInfo(j.deadline);
                      return (
                        <tr key={j.userJobId} className="group border-t border-line/70 align-top">
                          <td className="py-2.5 pr-2">
                            <ScorePill score={j.matchScore} />
                          </td>
                          <td className="max-w-0 px-2 py-2">
                            <Link
                              href={app?.stage ? `/applications/${app.id}` : `/jobs/${j.userJobId}`}
                              className="block truncate font-medium text-ink group-hover:underline focus-visible:outline-2 focus-visible:outline-signal"
                            >
                              {j.title}
                            </Link>
                            <span className="block truncate text-[12.5px] text-faint">
                              {[
                                j.via ? `via ${j.via}` : SOURCE_LABEL[j.source],
                                j.postedAt ? `posted ${timeAgo(j.postedAt)}` : null,
                                dl && !app ? dl.label : null,
                              ]
                                .filter(Boolean)
                                .join(", ")}
                            </span>
                          </td>
                          <td className="max-w-0 px-2 py-2.5">
                            <span className="block truncate text-muted-foreground">{j.remote ? "Remote" : (j.location ?? "—")}</span>
                          </td>
                          <td className="max-w-0 px-2 py-2.5">
                            <span className="block truncate text-muted-foreground">{j.salary ?? "—"}</span>
                          </td>
                          <td className="py-2.5 pl-2">
                            {app?.stage ? (
                              <StagePill stage={app.stage} />
                            ) : app ? (
                              <DeliveryPill status={app.status} />
                            ) : (
                              <span className="text-[13px] text-faint">
                                {j.status === "saved" ? "Saved" : j.status === "new" ? "New" : "Not applied"}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {best && (
            <ResearchPanel
              userJobId={best.userJobId}
              company={data.name}
              initial={
                data.research
                  ? {
                      id: data.research.id,
                      companyName: data.name,
                      status: "ready",
                      report: data.research.report,
                      sources: [],
                      model: null,
                      error: null,
                      createdAt: data.research.createdAt,
                    }
                  : null
              }
            />
          )}
        </div>

        <aside className="space-y-10">
          {best && <HiringEmails userJobId={best.userJobId} />}

          <section>
            <div className="mb-2 flex items-center justify-between border-b border-line pb-2">
              <h2 className="text-[15px] font-semibold text-ink">People</h2>
              <button
                type="button"
                onClick={() => setAdding(true)}
                className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px] text-muted-foreground hover:bg-black/[0.05] hover:text-ink focus-visible:outline-2 focus-visible:outline-signal"
              >
                <UserPlus className="size-3.5" /> Add
              </button>
            </div>
            {data.contacts.length === 0 ? (
              <p className="py-2 text-[14px] text-muted-foreground">
                Save the recruiter or hiring manager here, and they&apos;re offered when you apply to {data.name}.
              </p>
            ) : (
              <ul className="divide-y divide-line pt-1">
                {data.contacts.map((c) => (
                  <ContactRow
                    key={c.id}
                    c={c}
                    onRemove={async () => {
                      if (!(await confirm({ title: `Delete ${c.name}?`, confirmLabel: "Delete contact", destructive: true }))) return;
                      await api(`/contacts/${c.id}`, { method: "DELETE" }).catch((e) => toast("bad", errorMessage(e)));
                      await mutate();
                    }}
                  />
                ))}
              </ul>
            )}
          </section>
        </aside>
      </div>

      <ContactModal company={data.name} open={adding} onClose={() => setAdding(false)} onSaved={() => mutate()} />
    </div>
  );
}

const STAGE_RANK = { applied: 0, replied: 1, interviewing: 2, offer: 3, accepted: 4, rejected: -1, withdrawn: -2 } as const;

function Prop({ label, icon: Icon, children }: { label: string; icon: typeof Briefcase; children: React.ReactNode }) {
  return (
    <div className="flex h-9 items-center gap-2 text-[14px]">
      <dt className="flex w-32 flex-none items-center gap-2 text-muted-foreground">
        <Icon className="size-4 text-faint" /> {label}
      </dt>
      <dd className="flex min-w-0 flex-1 items-center font-medium text-ink tabular-nums">{children}</dd>
    </div>
  );
}

/** Addresses to apply to, from the email finder: recruiters first, with a copy button and a Google search for more. */
function HiringEmails({ userJobId }: { userJobId: string }) {
  const toast = useToast();
  const { data, mutate } = useJobEmails(userJobId);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  async function search() {
    setBusy(true);
    try {
      const res = await api<EmailFinderResult>(`/jobs/${userJobId}/emails/search`, { method: "POST" });
      await mutate(res, { revalidate: false });
      const n = res.candidates.filter((c) => c.source !== "guess").length;
      toast(n ? "good" : "info", n ? `Found ${n} address${n === 1 ? "" : "es"}.` : "No confirmed address found on Google.");
    } catch (err) {
      toast("bad", errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <div className="mb-2 flex items-center justify-between border-b border-line pb-2">
        <h2 className="text-[15px] font-semibold text-ink">Hiring emails</h2>
        {data?.canSearch && (
          <button
            type="button"
            onClick={search}
            disabled={busy}
            className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px] text-muted-foreground hover:bg-black/[0.05] hover:text-ink focus-visible:outline-2 focus-visible:outline-signal disabled:opacity-50"
          >
            <Search className="size-3.5" /> {busy ? "Searching…" : data.searchedAt ? "Search again" : "Find on Google"}
          </button>
        )}
      </div>
      {!data ? (
        <Skeleton className="h-16" />
      ) : data.candidates.length === 0 ? (
        <p className="py-2 text-[14px] text-muted-foreground">
          {data.canSearch
            ? "None in the job posts. Find on Google looks up the company's recruiter and HR addresses."
            : "None in the job posts."}
        </p>
      ) : (
        <ul className="pt-1">
          {data.candidates.map((c) => (
            <li
              key={c.email}
              className="group -mx-2 flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-black/[0.04]"
              title={c.note ?? undefined}
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14px] text-ink">{c.email}</span>
                <span className={clsx("block text-[12px]", c.source === "guess" ? "text-warn" : "text-faint")}>
                  {EMAIL_KIND_LABEL[c.kind]}
                  {c.source === "guess"
                    ? ", guessed"
                    : c.source === "google"
                      ? ", from Google"
                      : c.source === "contacts"
                        ? ", your contact"
                        : ", in a job post"}
                </span>
              </span>
              <button
                type="button"
                aria-label={`Copy ${c.email}`}
                onClick={async () => {
                  await navigator.clipboard.writeText(c.email);
                  setCopied(c.email);
                  setTimeout(() => setCopied((x) => (x === c.email ? null : x)), 1500);
                }}
                className="grid size-7 flex-none place-items-center rounded text-faint opacity-0 group-hover:opacity-100 hover:bg-black/5 hover:text-ink focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-signal [@media(hover:none)]:opacity-100"
              >
                {copied === c.email ? <Check className="size-3.5 text-good" /> : <Copy className="size-3.5" />}
              </button>
            </li>
          ))}
        </ul>
      )}
      {data?.searchedAt && <p className="mt-1 text-[12px] text-faint">Searched Google {timeAgo(data.searchedAt)}</p>}
    </section>
  );
}
