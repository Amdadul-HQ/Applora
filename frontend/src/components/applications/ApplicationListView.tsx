"use client";

import { CalendarClock, ChevronLeft, ChevronRight, Globe, Mail, Search } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import useSWR from "swr";
import { Badge, Button, Card, Empty, Input, LoadError, Select, Skeleton } from "@/components/kit";
import { fetcher } from "@/lib/api";
import { ALL_STAGES, CLOSED_STAGES, followUpInfo, formatDate, formatDateTime, STAGE_LABEL, STAGE_TONE } from "@/lib/format";
import type { ApplicationList } from "@/lib/types";

const PAGE_SIZE = 25;

/** Every application that went out, searchable and sortable, 25 at a time. */
export function ApplicationListView() {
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

  return (
    <div>
      <div className="mb-4 flex flex-wrap gap-2">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label="Search applications"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search by job, company or email"
            className="pl-9"
          />
        </div>
        <Select
          aria-label="Filter by stage"
          value={stage}
          onChange={(e) => {
            setStage(e.target.value);
            setPage(1);
          }}
          className="w-auto"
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
          className="w-auto"
        >
          <option value="updated">Recently updated</option>
          <option value="applied">Recently applied</option>
          <option value="follow_up">Follow-up date</option>
        </Select>
      </div>

      {!data && error ? (
        <LoadError error={error} onRetry={() => mutate()} />
      ) : !data ? (
        <Skeleton className="h-64" />
      ) : data.items.length === 0 ? (
        <Empty
          icon={<Search className="size-5" />}
          title={term || stage !== "all" ? "No applications match" : "No applications out yet"}
          description={term || stage !== "all" ? "Try another search or stage." : "Applications you send, or mark as applied, appear here."}
        />
      ) : (
        <Card className={isLoading ? "overflow-hidden opacity-60" : "overflow-hidden"}>
          <ul className="divide-y divide-line">
            {data.items.map((a) => {
              const follow = a.stage && !CLOSED_STAGES.includes(a.stage) ? followUpInfo(a.followUpAt) : null;
              return (
                <li key={a.id}>
                  <Link
                    href={`/applications/${a.id}`}
                    className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-3.5 hover:bg-paper/60"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-ink">{a.job.title}</span>
                        <span className="text-sm text-muted-foreground">at {a.job.company}</span>
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 text-[12.5px] text-muted-foreground">
                        {a.method === "email" ? <Mail className="size-3.5" /> : <Globe className="size-3.5" />}
                        {a.method === "email" ? `Emailed ${formatDate(a.sentAt)}` : `Applied ${formatDate(a.sentAt)}`}
                        {a.nextInterviewAt && (
                          <>
                            {" · "}
                            <CalendarClock className="size-3.5" /> Interview {formatDateTime(a.nextInterviewAt)}
                          </>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {follow && <Badge tone={follow.tone}>{follow.label}</Badge>}
                      {a.stage && <Badge tone={STAGE_TONE[a.stage]}>{STAGE_LABEL[a.stage]}</Badge>}
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>
        </Card>
      )}

      {data && data.total > PAGE_SIZE && (
        <nav aria-label="Pages" className="mt-4 flex items-center justify-between text-sm text-muted-foreground">
          <span>
            {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, data.total)} of {data.total}
          </span>
          <div className="flex gap-2">
            <Button size="sm" icon={<ChevronLeft className="size-4" />} disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
              Previous
            </Button>
            <Button size="sm" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
              Next <ChevronRight className="size-4" />
            </Button>
          </div>
        </nav>
      )}
    </div>
  );
}
