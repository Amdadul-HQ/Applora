"use client";

import { Building2, Search } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import { Badge, Card, Empty, Input, LoadError, PageHeader, Skeleton } from "@/components/kit";
import { fetcher } from "@/lib/api";
import { STAGE_LABEL, STAGE_TONE, timeAgo } from "@/lib/format";
import type { CompanySummary } from "@/lib/types";

export default function CompaniesPage() {
  const { data, error, mutate } = useSWR<{ items: CompanySummary[] }>("/companies", fetcher);
  const [q, setQ] = useState("");
  const items = data?.items.filter((c) => c.name.toLowerCase().includes(q.trim().toLowerCase())) ?? [];

  return (
    <div>
      <PageHeader
        title="Companies"
        description="Every company you've found jobs at, applied to or saved a contact for, with where you stand."
      />
      {data && data.items.length > 8 && (
        <div className="relative mb-4 max-w-sm">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label="Search companies"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search companies"
            className="pl-9"
          />
        </div>
      )}
      {!data && error ? (
        <LoadError error={error} onRetry={() => mutate()} />
      ) : !data ? (
        <Skeleton className="h-64" />
      ) : data.items.length === 0 ? (
        <Empty
          icon={<Building2 className="size-5" />}
          title="No companies yet"
          description="Companies appear here as Applora finds jobs for your roles."
        />
      ) : (
        <Card className="overflow-hidden">
          <ul className="divide-y divide-line">
            {items.map((c) => (
              <li key={c.key}>
                <Link
                  href={`/companies/${encodeURIComponent(c.key)}`}
                  className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3.5 hover:bg-paper/60"
                >
                  <div className="min-w-0 flex-1">
                    <div className="font-medium text-ink">{c.name}</div>
                    <div className="mt-0.5 text-[12.5px] text-muted-foreground">
                      {c.jobs} job{c.jobs === 1 ? "" : "s"} · {c.applications} application{c.applications === 1 ? "" : "s"}
                      {c.contacts ? ` · ${c.contacts} contact${c.contacts === 1 ? "" : "s"}` : ""}
                      {c.lastActivity ? ` · active ${timeAgo(c.lastActivity)}` : ""}
                    </div>
                  </div>
                  {c.furthestStage && <Badge tone={STAGE_TONE[c.furthestStage]}>{STAGE_LABEL[c.furthestStage]}</Badge>}
                </Link>
              </li>
            ))}
            {items.length === 0 && <li className="px-4 py-6 text-sm text-muted-foreground">No company matches “{q}”.</li>}
          </ul>
        </Card>
      )}
    </div>
  );
}
