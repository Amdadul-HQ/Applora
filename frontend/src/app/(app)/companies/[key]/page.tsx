"use client";

import { ArrowLeft, UserPlus, Users } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import useSWR from "swr";
import { ContactModal, ContactRow } from "@/components/applications/Contacts";
import { useConfirm } from "@/components/confirm";
import { useToast } from "@/components/Toast";
import { Badge, Button, Card, LoadError, Skeleton } from "@/components/kit";
import { api, ApiError, errorMessage, fetcher } from "@/lib/api";
import { deadlineInfo, DELIVERY_LABEL, DELIVERY_TONE, formatDate, STAGE_LABEL, STAGE_TONE } from "@/lib/format";
import type { CompanyDetail } from "@/lib/types";

const REC = { strong_apply: "Strong apply", apply: "Apply", consider: "Consider", avoid: "Avoid" } as const;

export default function CompanyPage() {
  const { key } = useParams<{ key: string }>();
  const toast = useToast();
  const confirm = useConfirm();
  const { data, error, mutate } = useSWR<CompanyDetail>(`/companies/${encodeURIComponent(decodeURIComponent(key))}`, fetcher);
  const [adding, setAdding] = useState(false);

  if (error instanceof ApiError && error.status === 404)
    return <p className="text-muted-foreground">There&apos;s nothing saved for this company.</p>;
  if (!data && error) return <LoadError error={error} onRetry={() => mutate()} />;
  if (!data) return <Skeleton className="h-96" />;

  return (
    <div>
      <Link href="/companies" className="mb-5 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-ink">
        <ArrowLeft className="size-4" /> All companies
      </Link>
      <h1 className="mb-6 font-display text-[36px] leading-tight tracking-tight">{data.name}</h1>

      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <div className="space-y-6">
          <section aria-labelledby="jobs-h">
            <h2 id="jobs-h" className="mb-3 text-[15px] font-semibold">
              Jobs and applications
            </h2>
            <Card className="overflow-hidden">
              <ul className="divide-y divide-line">
                {data.jobs.map((j) => {
                  const dl = deadlineInfo(j.deadline);
                  const href = j.application?.stage ? `/applications/${j.application.id}` : `/jobs/${j.userJobId}`;
                  return (
                    <li key={j.userJobId}>
                      <Link href={href} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3.5 hover:bg-paper/60">
                        <div className="min-w-0 flex-1">
                          <div className="font-medium text-ink">{j.title}</div>
                          <div className="mt-0.5 text-[12.5px] text-muted-foreground">
                            {[j.location, j.application?.sentAt ? `applied ${formatDate(j.application.sentAt)}` : dl?.label]
                              .filter(Boolean)
                              .join(" · ")}
                          </div>
                        </div>
                        {j.application?.stage ? (
                          <Badge tone={STAGE_TONE[j.application.stage]}>{STAGE_LABEL[j.application.stage]}</Badge>
                        ) : j.application ? (
                          <Badge tone={DELIVERY_TONE[j.application.status]}>{DELIVERY_LABEL[j.application.status]}</Badge>
                        ) : (
                          <Badge>Not applied</Badge>
                        )}
                      </Link>
                    </li>
                  );
                })}
                {data.jobs.length === 0 && <li className="px-4 py-6 text-sm text-muted-foreground">No jobs saved at this company.</li>}
              </ul>
            </Card>
          </section>

          {data.research?.report && (
            <section aria-labelledby="research-h">
              <h2 id="research-h" className="mb-3 text-[15px] font-semibold">
                Research
              </h2>
              <Card className="space-y-3 p-5 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <Badge
                    tone={
                      data.research.report.recommendation === "avoid"
                        ? "bad"
                        : data.research.report.recommendation === "consider"
                          ? "warn"
                          : "good"
                    }
                  >
                    {REC[data.research.report.recommendation]}
                  </Badge>
                  <span className="text-xs text-muted-foreground">{formatDate(data.research.createdAt)}</span>
                </div>
                <p className="text-ink-2">{data.research.report.summary}</p>
                {data.research.report.interviewProcess && (
                  <p>
                    <span className="font-medium text-ink">Interview process: </span>
                    <span className="text-ink-2">{data.research.report.interviewProcess}</span>
                  </p>
                )}
              </Card>
            </section>
          )}
        </div>

        <aside>
          <Card className="p-5">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-[15px] font-semibold">People</h2>
              <Button size="sm" icon={<UserPlus className="size-3.5" />} onClick={() => setAdding(true)}>
                Add
              </Button>
            </div>
            {data.contacts.length === 0 ? (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Users className="size-4" /> No contacts saved yet.
              </p>
            ) : (
              <ul className="divide-y divide-line">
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
          </Card>
        </aside>
      </div>

      <ContactModal company={data.name} open={adding} onClose={() => setAdding(false)} onSaved={() => mutate()} />
    </div>
  );
}
