"use client";

import clsx from "clsx";
import { Bookmark, BookmarkCheck, CalendarClock, EyeOff, Mail, MapPin, Wallet } from "lucide-react";
import Link from "next/link";
import type { JobRow } from "@/lib/types";
import { deadlineInfo, SOURCE_LABEL, timeAgo } from "@/lib/format";
import { ScoreRing } from "./ScoreRing";
import { Badge } from "./kit";
import { Button as ShadButton } from "./ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

const APP_TONE = { draft: "neutral", queued: "info", sending: "info", sent: "good", failed: "bad" } as const;
const APP_LABEL = { draft: "Draft", queued: "Sending soon", sending: "Sending", sent: "Applied", failed: "Send failed" } as const;

export function SalaryChip({ salary, estimated }: { salary: string | null; estimated: boolean }) {
  if (!salary) return <span className="text-[13px] text-faint">Salary not listed</span>;
  return (
    <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-ink">
      <Wallet className="size-3.5 text-good" />
      {salary}
      {estimated && (
        <span
          className="rounded bg-warn-soft px-1 py-px text-[10.5px] font-semibold text-warn"
          title="Estimated by Adzuna, not posted by the employer"
        >
          EST.
        </span>
      )}
    </span>
  );
}

export function DeadlineBadge({ deadline }: { deadline: string | null }) {
  const info = deadlineInfo(deadline);
  if (!info) return null;
  return (
    <Badge tone={info.tone} className="gap-1">
      <CalendarClock className="size-3" />
      {info.label}
    </Badge>
  );
}

export function JobCard({ row, onStatus }: { row: JobRow; onStatus?: (status: JobRow["status"]) => void }) {
  const j = row.job;
  return (
    <div className="group animate-rise relative flex gap-4 rounded-[var(--radius-card)] border border-line bg-card p-4 shadow-[var(--shadow-card)] transition-shadow hover:shadow-md sm:p-5">
      <ScoreRing score={row.matchScore} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
          <Link
            href={`/jobs/${row.id}`}
            className="min-w-0 text-[15.5px] leading-snug font-semibold text-ink after:absolute after:inset-0 hover:text-signal-dark"
          >
            {j.title}
          </Link>
          {row.application && <Badge tone={APP_TONE[row.application.status]}>{APP_LABEL[row.application.status]}</Badge>}
          {row.status === "new" && !row.application && <Badge tone="signal">New</Badge>}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground">
          <span className="font-medium text-ink-2">{j.company}</span>
          {j.location && (
            <span className="inline-flex items-center gap-1">
              <MapPin className="size-3.5" />
              {j.location}
            </span>
          )}
          {j.remote && <Badge tone="info">Remote</Badge>}
        </div>
        <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5">
          <SalaryChip salary={j.salary} estimated={j.salaryEstimated} />
          <DeadlineBadge deadline={j.deadline} />
          {j.applyEmail && (
            <span className="inline-flex items-center gap-1 text-[12.5px] text-good">
              <Mail className="size-3.5" /> Email apply
            </span>
          )}
          <span className="text-[12.5px] text-faint">
            {j.via ? `via ${j.via}` : SOURCE_LABEL[j.source]}
            {j.postedAt ? ` · ${timeAgo(j.postedAt)}` : ""}
          </span>
        </div>
        {row.matchReasons.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {row.matchReasons.slice(0, 4).map((r) => (
              <span
                key={r}
                className={clsx(
                  "rounded-md px-2 py-0.5 text-[11.5px]",
                  r.includes("below") ? "bg-bad-soft text-bad" : "bg-paper text-ink-2",
                )}
              >
                {r}
              </span>
            ))}
          </div>
        )}
      </div>
      {onStatus && (
        <div className="relative z-10 flex shrink-0 flex-col gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100">
          <Tooltip>
            <TooltipTrigger asChild>
              <ShadButton
                variant="ghost"
                size="icon-sm"
                onClick={() => onStatus(row.status === "saved" ? "new" : "saved")}
                className="text-muted-foreground hover:bg-paper hover:text-ink"
                aria-label={row.status === "saved" ? "Unsave" : "Save"}
              >
                {row.status === "saved" ? <BookmarkCheck className="size-4 text-signal" /> : <Bookmark className="size-4" />}
              </ShadButton>
            </TooltipTrigger>
            <TooltipContent side="left">{row.status === "saved" ? "Unsave" : "Save for later"}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <ShadButton
                variant="ghost"
                size="icon-sm"
                onClick={() => onStatus(row.status === "hidden" ? "new" : "hidden")}
                className="text-muted-foreground hover:bg-paper hover:text-ink"
                aria-label={row.status === "hidden" ? "Unhide" : "Hide"}
              >
                <EyeOff className="size-4" />
              </ShadButton>
            </TooltipTrigger>
            <TooltipContent side="left">{row.status === "hidden" ? "Unhide" : "Hide this job"}</TooltipContent>
          </Tooltip>
        </div>
      )}
    </div>
  );
}
