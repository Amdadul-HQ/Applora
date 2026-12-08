"use client";

import clsx from "clsx";
import { Building2, ChevronRight, Globe, LayoutGrid, Search, Table2 } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useMemo, useState } from "react";
import useSWR from "swr";
import { DeliveryPill, StagePill } from "@/components/applications/StagePill";
import { Monogram, People, RecommendationPill, ScorePill } from "@/components/companies/bits";
import { Empty, Input, LoadError, Select, Skeleton } from "@/components/kit";
import { fetcher } from "@/lib/api";
import { CLOSED_STAGES, timeAgo } from "@/lib/format";
import type { CompanyDetail, CompanySummary } from "@/lib/types";

type Filter = "all" | "applied" | "interviewing" | "not_applied" | "contacts" | "researched";
const FILTERS: { id: Filter; label: string; match: (c: CompanySummary) => boolean }[] = [
  { id: "all", label: "All", match: () => true },
  { id: "applied", label: "Applied", match: (c) => c.applications > 0 },
  { id: "interviewing", label: "Interviewing or offer", match: (c) => c.furthestStage === "interviewing" || c.furthestStage === "offer" },
  { id: "not_applied", label: "Not applied yet", match: (c) => c.applications === 0 && c.jobs > 0 },
  { id: "contacts", label: "Has contacts", match: (c) => c.contacts > 0 },
  { id: "researched", label: "Researched", match: (c) => Boolean(c.research) },
];

type Sort = "activity" | "match" | "jobs" | "name";
const SORTS: Record<Sort, (a: CompanySummary, b: CompanySummary) => number> = {
  activity: (a, b) => (b.lastActivity ?? "").localeCompare(a.lastActivity ?? ""),
  match: (a, b) => b.bestMatch - a.bestMatch,
  jobs: (a, b) => b.jobs - a.jobs || b.newJobs - a.newJobs,
  name: (a, b) => a.name.localeCompare(b.name),
};

const where = (c: CompanySummary) => [...c.locations, ...(c.remote ? ["Remote"] : [])].join(", ");

function CompaniesInner() {
  const params = useSearchParams();
  const router = useRouter();
  const { data, error, mutate } = useSWR<{ items: CompanySummary[] }>("/companies", fetcher);
  // View, filter and sort live in the URL, so going back to this page keeps them.
  const view = params.get("view") === "gallery" ? "gallery" : "table";
  const filter = (params.get("filter") as Filter) ?? "all";
  const sort = (params.get("sort") as Sort) ?? "activity";
  const [q, setQ] = useState(params.get("q") ?? "");
  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v && !(k === "view" && v === "table") && !(k === "filter" && v === "all") && !(k === "sort" && v === "activity")) next.set(k, v);
      else next.delete(k);
    }
    router.replace(`/companies${next.size ? `?${next}` : ""}`, { scroll: false });
  };

  const all = useMemo(() => data?.items ?? [], [data]);
  const items = useMemo(() => {
    const term = q.trim().toLowerCase();
    const f = FILTERS.find((x) => x.id === filter) ?? FILTERS[0]!;
    return all
      .filter(f.match)
      .filter(
        (c) =>
          !term || c.name.toLowerCase().includes(term) || c.domain?.includes(term) || c.people.some((p) => p.toLowerCase().includes(term)),
      )
      .sort(SORTS[sort] ?? SORTS.activity);
  }, [all, q, filter, sort]);

  return (
    <div>
      <header className="mb-6">
        <h1 className="font-display text-[34px] leading-none tracking-tight text-ink">Companies</h1>
        <p className="mt-2 text-[15px] text-ink-2">
          {data
            ? `${all.length} ${all.length === 1 ? "company" : "companies"} from your job matches, applications and contacts.`
            : "Every company you've found jobs at, applied to or saved a contact for."}
        </p>
      </header>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
          <Input
            aria-label="Search companies"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              set({ q: e.target.value.trim() });
            }}
            placeholder="Search by name, website or contact"
            className="h-9 pl-9"
          />
        </div>
        <Select aria-label="Sort" value={sort} onChange={(e) => set({ sort: e.target.value })} className="h-9 w-auto">
          <option value="activity">Recent activity</option>
          <option value="match">Best match</option>
          <option value="jobs">Most jobs</option>
          <option value="name">Name</option>
        </Select>
        <div role="group" aria-label="View" className="ml-auto inline-flex rounded-lg bg-black/[0.05] p-0.5">
          {(
            [
              ["table", "Table", Table2],
              ["gallery", "Gallery", LayoutGrid],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              aria-pressed={view === id}
              onClick={() => set({ view: id })}
              className={clsx(
                "inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-[13px] focus-visible:outline-2 focus-visible:outline-signal",
                view === id ? "bg-card font-medium text-ink shadow-[0_1px_2px_rgba(18,24,38,0.1)]" : "text-muted-foreground hover:text-ink",
              )}
            >
              <Icon className="size-4" /> {label}
            </button>
          ))}
        </div>
      </div>

      <div role="group" aria-label="Show" className="mb-4 flex flex-wrap gap-1.5">
        {FILTERS.map((f) => {
          const n = all.filter(f.match).length;
          const active = filter === f.id;
          if (f.id !== "all" && n === 0 && !active) return null;
          return (
            <button
              key={f.id}
              type="button"
              aria-pressed={active}
              onClick={() => set({ filter: f.id })}
              className={clsx(
                "inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] transition-colors focus-visible:outline-2 focus-visible:outline-signal",
                active ? "bg-ink text-white" : "text-ink-2 hover:bg-black/[0.05]",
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
        <Skeleton className="h-80" />
      ) : all.length === 0 ? (
        <Empty
          icon={<Building2 className="size-5" />}
          title="No companies yet"
          description="Companies show up here as Applora finds jobs for your roles, or when you save a contact."
          action={
            <Link href="/roles" className="text-sm font-medium text-ink underline">
              Add a role
            </Link>
          }
        />
      ) : items.length === 0 ? (
        <p className="rounded-lg border border-line bg-card px-4 py-8 text-center text-[14px] text-muted-foreground">
          No company matches{q.trim() ? ` "${q.trim()}"` : " this filter"}.
        </p>
      ) : view === "table" ? (
        <CompanyTable items={items} />
      ) : (
        <CompanyGallery items={items} />
      )}
    </div>
  );
}

function StatusCell({ c }: { c: CompanySummary }) {
  if (c.furthestStage) return <StagePill stage={c.furthestStage} />;
  if (c.drafts > 0) return <DeliveryPill status="draft" />;
  return <span className="text-[13px] text-faint">Not applied</span>;
}

function CompanyTable({ items }: { items: CompanySummary[] }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="overflow-x-auto rounded-lg border border-line bg-card">
      <table className="w-full min-w-[980px] border-collapse text-left text-[13.5px]">
        <thead>
          <tr className="border-b border-line text-[12.5px] text-muted-foreground">
            <th className="h-9 w-[26%] pl-3 font-normal">Company</th>
            <th className="h-9 w-[12%] px-3 font-normal">Status</th>
            <th className="h-9 w-[9%] px-3 font-normal">Jobs</th>
            <th className="h-9 w-[8%] px-3 font-normal">Match</th>
            <th className="h-9 w-[15%] px-3 font-normal">Where</th>
            <th className="h-9 w-[10%] px-3 font-normal">People</th>
            <th className="h-9 w-[10%] px-3 font-normal">Research</th>
            <th className="h-9 pr-4 font-normal">Last activity</th>
          </tr>
        </thead>
        <tbody>
          {items.map((c) => (
            <CompanyRows key={c.key} c={c} open={open === c.key} onToggle={() => setOpen((o) => (o === c.key ? null : c.key))} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** One company row, and its jobs underneath when it's expanded. The jobs load on first open. */
function CompanyRows({ c, open, onToggle }: { c: CompanySummary; open: boolean; onToggle: () => void }) {
  const href = `/companies/${encodeURIComponent(c.key)}`;
  return (
    <>
      <tr className={clsx("group border-b border-line/70", open ? "bg-[#fafaf8]" : "hover:bg-[#fafaf8]")}>
        <td className="max-w-0 py-2 pr-3 pl-2">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onToggle}
              disabled={c.jobs === 0}
              aria-expanded={open}
              aria-label={`${open ? "Hide" : "Show"} jobs at ${c.name}`}
              className="grid size-6 flex-none place-items-center rounded text-faint hover:bg-black/5 hover:text-ink focus-visible:outline-2 focus-visible:outline-signal disabled:invisible"
            >
              <ChevronRight className={clsx("size-4 transition-transform duration-150", open && "rotate-90")} />
            </button>
            <Monogram name={c.name} size={26} />
            <div className="min-w-0 pl-1">
              <Link
                href={href}
                className="block truncate font-medium text-ink hover:underline focus-visible:outline-2 focus-visible:outline-signal"
              >
                {c.name}
              </Link>
              {c.domain && <span className="block truncate text-[12px] text-faint">{c.domain}</span>}
            </div>
          </div>
        </td>
        <td className="px-3 py-2">
          <StatusCell c={c} />
        </td>
        <td className="px-3 py-2 whitespace-nowrap tabular-nums">
          <span className="text-ink">{c.jobs}</span>
          {c.newJobs > 0 && <span className="ml-1.5 text-[12px] font-medium text-signal-dark">{c.newJobs} new</span>}
        </td>
        <td className="px-3 py-2">{c.jobs > 0 ? <ScorePill score={c.bestMatch} /> : <span className="text-faint">—</span>}</td>
        <td className="max-w-0 px-3 py-2">
          <span className="block truncate text-muted-foreground" title={where(c)}>
            {where(c) || "—"}
          </span>
        </td>
        <td className="px-3 py-2">
          <People names={c.people} total={c.contacts} />
        </td>
        <td className="px-3 py-2">
          {c.research?.recommendation ? <RecommendationPill value={c.research.recommendation} /> : <span className="text-faint">—</span>}
        </td>
        <td className="py-2 pr-4 whitespace-nowrap text-muted-foreground">{c.lastActivity ? timeAgo(c.lastActivity) : "—"}</td>
      </tr>
      {open && (
        <tr className="border-b border-line/70 bg-[#fafaf8]">
          <td colSpan={8} className="px-3 pt-0 pb-3 pl-[52px]">
            <JobsPreview companyKey={c.key} href={href} />
          </td>
        </tr>
      )}
    </>
  );
}

function JobsPreview({ companyKey, href }: { companyKey: string; href: string }) {
  const { data, error } = useSWR<CompanyDetail>(`/companies/${encodeURIComponent(companyKey)}`, fetcher);
  if (error) return <p className="py-2 text-[13px] text-bad">Couldn&apos;t load the jobs.</p>;
  if (!data) return <Skeleton className="h-16" />;
  const shown = data.jobs.slice(0, 5);
  return (
    <div className="motion-safe:animate-in motion-safe:fade-in">
      <ul className="overflow-hidden rounded-md border border-line bg-card">
        {shown.map((j) => {
          const app = j.application;
          return (
            <li key={j.userJobId} className="border-b border-line/70 last:border-b-0">
              <Link
                href={app?.stage ? `/applications/${app.id}` : `/jobs/${j.userJobId}`}
                className="flex items-center gap-3 px-3 py-2 text-[13.5px] hover:bg-[#fafaf8]"
              >
                <ScorePill score={j.matchScore} />
                <span className="min-w-0 flex-1 truncate text-ink">{j.title}</span>
                <span className="hidden truncate text-[12.5px] text-muted-foreground sm:block">
                  {j.remote ? "Remote" : (j.location ?? "")}
                </span>
                {j.salary && <span className="hidden text-[12.5px] whitespace-nowrap text-muted-foreground md:block">{j.salary}</span>}
                {app?.stage ? (
                  <StagePill stage={app.stage} />
                ) : app ? (
                  <DeliveryPill status={app.status} />
                ) : (
                  <span className="text-[12.5px] text-faint">
                    {j.status === "new" ? "New" : j.status === "saved" ? "Saved" : "Not applied"}
                  </span>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
      {data.jobs.length > shown.length && (
        <Link href={href} className="mt-1.5 inline-block text-[13px] text-muted-foreground hover:text-ink">
          All {data.jobs.length} jobs at {data.name}
        </Link>
      )}
    </div>
  );
}

function CompanyGallery({ items }: { items: CompanySummary[] }) {
  return (
    <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {items.map((c) => {
        const open = c.furthestStage && !CLOSED_STAGES.includes(c.furthestStage);
        return (
          <li key={c.key}>
            <Link
              href={`/companies/${encodeURIComponent(c.key)}`}
              className="flex h-full flex-col rounded-lg border border-line bg-card p-4 transition-[border-color,box-shadow] hover:border-line-strong hover:shadow-[0_2px_8px_-2px_rgba(18,24,38,0.12)] focus-visible:outline-2 focus-visible:outline-signal"
            >
              <div className="flex items-start gap-3">
                <Monogram name={c.name} size={36} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[15px] font-semibold text-ink">{c.name}</div>
                  {c.domain ? (
                    <div className="flex items-center gap-1 truncate text-[12.5px] text-faint">
                      <Globe className="size-3" /> {c.domain}
                    </div>
                  ) : (
                    <div className="text-[12.5px] text-faint">{where(c) || "Location not listed"}</div>
                  )}
                </div>
                {c.jobs > 0 && <ScorePill score={c.bestMatch} />}
              </div>

              <dl className="mt-4 grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 text-[13px]">
                <dt className="text-muted-foreground">Status</dt>
                <dd>
                  <StatusCell c={c} />
                </dd>
                <dt className="text-muted-foreground">Jobs</dt>
                <dd className="text-ink tabular-nums">
                  {c.jobs}
                  {c.newJobs > 0 && <span className="ml-1.5 font-medium text-signal-dark">{c.newJobs} new</span>}
                </dd>
                {c.domain && where(c) && (
                  <>
                    <dt className="text-muted-foreground">Where</dt>
                    <dd className="truncate text-ink-2">{where(c)}</dd>
                  </>
                )}
                {c.contacts > 0 && (
                  <>
                    <dt className="text-muted-foreground">People</dt>
                    <dd>
                      <People names={c.people} total={c.contacts} />
                    </dd>
                  </>
                )}
                {c.research?.recommendation && (
                  <>
                    <dt className="text-muted-foreground">Research</dt>
                    <dd>
                      <RecommendationPill value={c.research.recommendation} />
                    </dd>
                  </>
                )}
              </dl>

              <div className={clsx("mt-auto pt-4 text-[12.5px]", open ? "text-ink-2" : "text-faint")}>
                {c.lastActivity ? `Active ${timeAgo(c.lastActivity)}` : "No activity yet"}
              </div>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

export default function CompaniesPage() {
  return (
    <Suspense>
      <CompaniesInner />
    </Suspense>
  );
}
