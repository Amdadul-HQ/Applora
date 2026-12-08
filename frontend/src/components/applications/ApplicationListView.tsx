"use client";

import clsx from "clsx";
import { CalendarClock, ChevronLeft, ChevronRight, Globe, Mail, Search } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import useSWR from "swr";
import { Button, Empty, Input, LoadError, Select, Skeleton } from "@/components/kit";
import { fetcher } from "@/lib/api";
import { ALL_STAGES, CLOSED_STAGES, followUpInfo, formatDate, formatDateTime, STAGE_LABEL } from "@/lib/format";
import type { ApplicationList, ApplicationRow } from "@/lib/types";
import { StagePill } from "./StagePill";

const PAGE_SIZE = 25;

/** Every application as a table, like a Notion database: searchable, filterable by stage, 25 rows at a time. */
export function ApplicationListView() {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  const [stage, setStage] = useState("all");
  const [sort, setSort] = useState("updated");
  const [page, setPage] = useState(1);
  useEffect(() => {
    const t = setTimeout(() => {
      setTerm(q.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [q]);

  const params = new URLSearchParams({ view: "pipeline", stage, sort, page: String(page), pageSize: String(PAGE_SIZE) });
  if (term) params.set("q", term);
  const { data, error, mutate, isLoading } = useSWR<ApplicationList>(`/applications?${params}`, fetcher, { keepPreviousData: true });
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE_SIZE)) : 1;
  const filtered = Boolean(term) || stage !== "all";

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1 sm:max-w-sm">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" />
          <Input
            aria-label="Search applications"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search by job, company or email"
            className="h-9 pl-9"
          />
        </div>
        <Select
          aria-label="Filter by stage"
          value={stage}
          onChange={(e) => {
            setStage(e.target.value);
            setPage(1);
          }}
          className="h-9 w-auto"
        >
          <option value="all">All stages</option>
          <option value="open">Still open</option>
          <option value="closed">Closed</option>
          {ALL_STAGES.map((s) => (
            <option key={s} value={s}>
              {STAGE_LABEL[s]}
            </option>
          ))}
        </Select>
        <Select
          aria-label="Sort"
          value={sort}
          onChange={(e) => {
            setSort(e.target.value);
            setPage(1);
          }}
          className="h-9 w-auto"
        >
          <option value="updated">Recently updated</option>
          <option value="applied">Recently applied</option>
          <option value="follow_up">Follow-up date</option>
        </Select>
        {data && <span className="ml-auto text-[13px] text-faint tabular-nums">{data.total} total</span>}
      </div>

      {!data && error ? (
        <LoadError error={error} onRetry={() => mutate()} />
      ) : !data ? (
        <Skeleton className="h-64" />
      ) : data.items.length === 0 ? (
        <Empty
          icon={<Search className="size-5" />}
          title={filtered ? "No applications match" : "No applications out yet"}
          description={filtered ? "Try another search or stage." : "Applications you send, or mark as applied, show up here."}
        />
      ) : (
        <div className={clsx("overflow-x-auto rounded-lg border border-line bg-card transition-opacity", isLoading && "opacity-60")}>
          <table className="w-full min-w-[760px] border-collapse text-left text-[13.5px]">
            <thead>
              <tr className="border-b border-line text-[12.5px] text-muted-foreground">
                <Th className="w-[34%] pl-4">Role</Th>
                <Th className="w-[18%]">Company</Th>
                <Th className="w-[13%]">Stage</Th>
                <Th className="w-[11%]">Applied</Th>
                <Th className="w-[9%]">Via</Th>
                <Th className="pr-4">Next step</Th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((a) => (
                <Row key={a.id} a={a} onOpen={() => router.push(`/applications/${a.id}`)} />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data && data.total > PAGE_SIZE && (
        <nav aria-label="Pages" className="mt-3 flex items-center justify-between text-[13px] text-muted-foreground">
          <span className="tabular-nums">
            {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, data.total)} of {data.total}
          </span>
          <div className="flex gap-1.5">
            <Button size="sm" variant="ghost" icon={<ChevronLeft className="size-4" />} disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
              Previous
            </Button>
            <Button size="sm" variant="ghost" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
              Next <ChevronRight className="size-4" />
            </Button>
          </div>
        </nav>
      )}
    </div>
  );
}

function Th({ children, className }: { children: React.ReactNode; className?: string }) {
  return <th className={clsx("h-9 px-3 font-normal", className)}>{children}</th>;
}

/** One application. The whole row opens it; the role is also a real link for keyboards and middle-clicks. */
function Row({ a, onOpen }: { a: ApplicationRow; onOpen: () => void }) {
  const open = a.stage && !CLOSED_STAGES.includes(a.stage);
  const follow = open ? followUpInfo(a.followUpAt) : null;
  return (
    <tr
      onClick={(e) => {
        if (!(e.target as HTMLElement).closest("a")) onOpen();
      }}
      className={clsx("h-11 cursor-pointer border-b border-line/70 last:border-b-0 hover:bg-[#fafaf8]", !open && "text-muted-foreground")}
    >
      <td className="max-w-0 py-2 pr-3 pl-4">
        <Link
          href={`/applications/${a.id}`}
          className={clsx("block truncate font-medium hover:underline focus-visible:outline-2 focus-visible:outline-signal", open ? "text-ink" : "text-ink-2")}
        >
          {a.job.title}
        </Link>
      </td>
      <td className="max-w-0 px-3 py-2">
        <span className="block truncate">{a.job.company}</span>
      </td>
      <td className="px-3 py-2">{a.stage && <StagePill stage={a.stage} />}</td>
      <td className="px-3 py-2 whitespace-nowrap text-muted-foreground tabular-nums">{formatDate(a.sentAt)}</td>
      <td className="px-3 py-2 whitespace-nowrap text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          {a.method === "email" ? <Mail className="size-3.5 text-faint" /> : <Globe className="size-3.5 text-faint" />}
          {a.method === "email" ? "Email" : "Elsewhere"}
        </span>
      </td>
      <td className="py-2 pr-4 pl-3 whitespace-nowrap">
        {a.nextInterviewAt ? (
          <span className="inline-flex items-center gap-1.5 font-medium text-[#8c4a0c]">
            <CalendarClock className="size-3.5" /> Interview {formatDateTime(a.nextInterviewAt)}
          </span>
        ) : follow ? (
          <span className={clsx(follow.tone === "bad" ? "font-medium text-bad" : follow.tone === "warn" ? "font-medium text-warn" : "text-muted-foreground")}>
            {follow.label}
          </span>
        ) : (
          <span className="text-faint">—</span>
        )}
      </td>
    </tr>
  );
}
