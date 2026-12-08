"use client";

import clsx from "clsx";
import { BriefcaseBusiness, ChevronLeft, ChevronRight, ClipboardPaste, RefreshCw, Search } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import useSWR from "swr";
import { ImportPostModal } from "@/components/ImportPostModal";
import { JobCard } from "@/components/JobCard";
import { useToast } from "@/components/Toast";
import { Button, Empty, Input, PageHeader, Select, Skeleton, LoadError } from "@/components/kit";
import { Button as ShadButton } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api, errorMessage, fetcher } from "@/lib/api";
import type { JobRow, Role } from "@/lib/types";

/** A sync stops waiting after this long; searches that finish later still show up on the next refresh. */
const SYNC_TIMEOUT_MS = 3 * 60_000;

const TABS = [
  { id: "all", label: "All" },
  { id: "new", label: "New" },
  { id: "saved", label: "Saved" },
  { id: "applied", label: "Applied" },
  { id: "hidden", label: "Hidden" },
];

function JobsInner() {
  const params = useSearchParams();
  const router = useRouter();
  const toast = useToast();
  const [importOpen, setImportOpen] = useState(params.get("import") === "1");
  const [q, setQ] = useState(params.get("q") ?? "");

  const filters = {
    status: params.get("status") ?? "all",
    roleId: params.get("roleId") ?? "",
    minScore: params.get("minScore") ?? "0",
    sort: params.get("sort") ?? "score",
    hasEmail: params.get("hasEmail") ?? "",
    hasSalary: params.get("hasSalary") ?? "",
    remote: params.get("remote") ?? "",
    closed: params.get("closed") ?? "",
    page: params.get("page") ?? "1",
    q: params.get("q") ?? "",
  };
  const setFilter = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v && v !== "0" && !(k === "status" && v === "all") && !(k === "sort" && v === "score")) next.set(k, v);
      else next.delete(k);
    }
    if (!("page" in patch)) next.delete("page");
    router.replace(`/jobs?${next}`, { scroll: false });
  };

  useEffect(() => {
    const t = setTimeout(() => q !== filters.q && setFilter({ q }), 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const query = useMemo(() => {
    const s = new URLSearchParams();
    Object.entries(filters).forEach(([k, v]) => v && s.set(k, v));
    return s.toString();
  }, [params]); // eslint-disable-line react-hooks/exhaustive-deps

  const { data, mutate, isLoading, error } = useSWR<{ items: JobRow[]; total: number; page: number; pageSize: number }>(
    `/jobs?${query}`,
    fetcher,
    { keepPreviousData: true },
  );
  const [sync, setSync] = useState<{ startedAt: string; roleIds: string[] } | null>(null);
  const { data: roles } = useSWR<{ items: Role[] }>("/roles", fetcher, {
    // While syncing, watch each role until its search has finished after the sync started.
    refreshInterval: () => (sync ? 3000 : 0),
    onSuccess: (d) => {
      if (!sync) return;
      const searched = d.items.filter((r) => sync.roleIds.includes(r.id) && r.lastSearch && r.lastSearch.at > sync.startedAt);
      const timedOut = Date.now() - new Date(sync.startedAt).getTime() > SYNC_TIMEOUT_MS;
      if (searched.length < sync.roleIds.length && !timedOut) return;
      setSync(null);
      void mutate();
      const added = searched.reduce((n, r) => n + (r.lastSearch?.added ?? 0), 0);
      if (searched.length < sync.roleIds.length) toast("info", "Some searches are still running. New jobs will appear when they finish.");
      else toast("good", added ? `Synced. ${added} new job${added === 1 ? "" : "s"} added.` : "Synced. No new jobs since the last search.");
    },
  });

  async function startSync() {
    try {
      const res = await api<{ queued: number; skipped: number; roleIds: string[]; startedAt: string }>("/roles/sync", { method: "POST" });
      setSync({ startedAt: res.startedAt, roleIds: res.roleIds });
      toast(
        "info",
        res.skipped
          ? `Searching ${res.queued} role${res.queued === 1 ? "" : "s"}. ${res.skipped} skipped: no manual searches left today.`
          : `Searching ${res.queued} role${res.queued === 1 ? "" : "s"} for the latest jobs…`,
      );
    } catch (err) {
      toast("bad", errorMessage(err));
    }
  }

  async function setStatus(row: JobRow, status: JobRow["status"]) {
    try {
      await api(`/jobs/${row.id}`, { method: "PATCH", body: { status } });
      await mutate();
      if (status === "hidden") toast("info", "Job hidden. Find it under the Hidden tab.");
    } catch (err) {
      toast("bad", errorMessage(err));
    }
  }

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const chip = (key: "hasEmail" | "hasSalary" | "remote" | "closed", label: string) => (
    <ShadButton
      variant={filters[key] ? "dark" : "outline"}
      size="sm"
      aria-pressed={Boolean(filters[key])}
      onClick={() => setFilter({ [key]: filters[key] ? "" : "true" })}
      className="h-9 rounded-full px-3.5 font-normal"
    >
      {label}
    </ShadButton>
  );

  return (
    <div>
      <PageHeader
        title="Jobs"
        description="Hiring posts found for your roles, scored against your CV. Salaries marked EST. are estimates."
        actions={
          <div className="flex gap-2">
            <Button
              icon={<RefreshCw className={clsx("size-4", sync && "animate-spin")} />}
              onClick={startSync}
              disabled={Boolean(sync)}
              title="Search all your active roles now and add the latest jobs"
            >
              {sync ? "Syncing…" : "Sync jobs"}
            </Button>
            <Button icon={<ClipboardPaste className="size-4" />} onClick={() => setImportOpen(true)}>
              Import a post
            </Button>
          </div>
        }
      />

      <Tabs value={filters.status} onValueChange={(v) => setFilter({ status: v })} className="mb-4">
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

      <div className="mb-5 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search title, company or location" className="pl-9" />
        </div>
        <Select
          value={filters.roleId}
          onChange={(e) => setFilter({ roleId: e.target.value })}
          className="w-auto min-w-40"
          aria-label="Role"
        >
          <option value="">All roles</option>
          {roles?.items.map((r) => (
            <option key={r.id} value={r.id}>
              {r.title}
            </option>
          ))}
        </Select>
        <Select
          value={filters.minScore}
          onChange={(e) => setFilter({ minScore: e.target.value })}
          className="w-auto"
          aria-label="Minimum match"
        >
          <option value="0">Any match</option>
          <option value="50">50+ match</option>
          <option value="75">75+ match</option>
        </Select>
        <Select value={filters.sort} onChange={(e) => setFilter({ sort: e.target.value })} className="w-auto" aria-label="Sort">
          <option value="score">Best match</option>
          <option value="date">Newest</option>
          <option value="salary">Highest pay</option>
        </Select>
      </div>
      <div className="mb-5 flex flex-wrap gap-2">
        {chip("hasSalary", "Shows salary")}
        {chip("hasEmail", "Apply by email")}
        {chip("remote", "Remote")}
        {chip("closed", "Show closed")}
        {data && <span className="ml-auto self-center text-[13px] text-muted-foreground">{data.total} jobs</span>}
      </div>

      <div className={clsx("space-y-3", isLoading && data && "opacity-60")}>
        {!data && error ? (
          <LoadError error={error} onRetry={() => mutate()} />
        ) : !data ? (
          [0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-32" />)
        ) : data.items.length ? (
          data.items.map((row) => <JobCard key={row.id} row={row} onStatus={(s) => setStatus(row, s)} />)
        ) : (
          <Empty
            icon={<BriefcaseBusiness className="size-5" />}
            title="No jobs match these filters"
            description={
              roles?.items.length
                ? "Try clearing filters, run a search from Roles, or import a post."
                : "Add a role first so Applora knows what to look for."
            }
            action={
              <Link href="/roles">
                <Button variant="primary">Go to roles</Button>
              </Link>
            }
          />
        )}
      </div>

      {pages > 1 && (
        <div className="mt-6 flex items-center justify-center gap-2">
          <Button
            size="sm"
            icon={<ChevronLeft className="size-4" />}
            disabled={Number(filters.page) <= 1}
            onClick={() => setFilter({ page: String(Number(filters.page) - 1) })}
          >
            Previous
          </Button>
          <span className="px-2 text-sm text-muted-foreground">
            Page {filters.page} of {pages}
          </span>
          <Button size="sm" disabled={Number(filters.page) >= pages} onClick={() => setFilter({ page: String(Number(filters.page) + 1) })}>
            Next <ChevronRight className="size-4" />
          </Button>
        </div>
      )}

      <ImportPostModal open={importOpen} onClose={() => setImportOpen(false)} onImported={() => mutate()} />
    </div>
  );
}

export default function JobsPage() {
  return (
    <Suspense>
      <JobsInner />
    </Suspense>
  );
}
