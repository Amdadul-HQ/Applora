"use client";

import { BarChart3 } from "lucide-react";
import Link from "next/link";
import useSWR from "swr";
import { Badge, Card, Empty, LoadError, PageHeader, Skeleton } from "@/components/kit";
import { fetcher } from "@/lib/api";
import { timeAgo } from "@/lib/format";
import { useMe } from "@/lib/hooks";

type Item = {
  id: string;
  companyName: string;
  status: "pending" | "ready" | "failed";
  recommendation: string | null;
  createdAt: string;
  jobId: string | null;
};
const REC: Record<string, { label: string; tone: "good" | "warn" | "bad" }> = {
  strong_apply: { label: "Strong fit", tone: "good" },
  apply: { label: "Good fit", tone: "good" },
  consider: { label: "Consider", tone: "warn" },
  avoid: { label: "Think twice", tone: "bad" },
};

export default function ResearchPage() {
  const { data: me } = useMe();
  const { data, error, mutate } = useSWR<{ items: Item[] }>("/research", fetcher);
  return (
    <div>
      <PageHeader
        title="Company research"
        description={
          me
            ? `AI reports you've run. ${me.limits.researchPerMonth ? `${me.usage.researchThisMonth} of ${me.limits.researchPerMonth} used this month.` : "Available on Pro."}`
            : undefined
        }
      />
      {!data && error ? (
        <LoadError error={error} onRetry={() => mutate()} />
      ) : !data ? (
        <Skeleton className="h-40" />
      ) : data.items.length === 0 ? (
        <Empty
          icon={<BarChart3 className="size-5" />}
          title="No research yet"
          description="Open any job and click Research to get a report on the company."
        />
      ) : (
        <Card className="divide-y divide-line">
          {data.items.map((r) => (
            <div key={r.id} className="flex items-center justify-between gap-3 px-5 py-3.5">
              <div>
                <div className="font-medium">{r.companyName}</div>
                <div className="text-xs text-muted-foreground">{timeAgo(r.createdAt)}</div>
              </div>
              <div className="flex items-center gap-3">
                {r.status === "ready" && r.recommendation ? (
                  <Badge tone={REC[r.recommendation]?.tone}>{REC[r.recommendation]?.label}</Badge>
                ) : (
                  <Badge tone={r.status === "failed" ? "bad" : "info"}>{r.status}</Badge>
                )}
                {r.jobId && (
                  <Link href={`/jobs?q=${encodeURIComponent(r.companyName)}`} className="text-sm text-signal-dark hover:underline">
                    View job
                  </Link>
                )}
              </div>
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}
