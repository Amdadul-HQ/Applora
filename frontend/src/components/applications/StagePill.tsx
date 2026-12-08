import clsx from "clsx";
import { DELIVERY_LABEL, STAGE_LABEL } from "@/lib/format";
import type { ApplicationStatus, Stage } from "@/lib/types";

/**
 * Soft, Notion-style colors per stage: a pill for the label and a faint tint for its board column. Hues follow how far
 * an application got (grey sent, blue heard back, amber talking, green offer), so a glance at the board reads as progress.
 */
export const STAGE_STYLE: Record<Stage, { pill: string; dot: string }> = {
  applied: { pill: "bg-[#ebe9e3] text-[#4a463e]", dot: "bg-[#9a958a]" },
  replied: { pill: "bg-[#dfe9fa] text-[#22549b]", dot: "bg-[#4a7fd1]" },
  interviewing: { pill: "bg-[#fae6d2] text-[#8c4a0c]", dot: "bg-[#d9822b]" },
  offer: { pill: "bg-[#dcf0e4] text-[#1a6641]", dot: "bg-[#2f9a64]" },
  accepted: { pill: "bg-[#dcf0e4] text-[#1a6641]", dot: "bg-[#2f9a64]" },
  rejected: { pill: "bg-[#f8e0dd] text-[#a3332a]", dot: "bg-[#d4544a]" },
  withdrawn: { pill: "bg-[#e9e6ef] text-[#564f6b]", dot: "bg-[#8c84a3]" },
};

/** Column backgrounds, a step lighter than the pills. Closed applications share one quiet column. */
export const COLUMN_TINT: Record<Stage | "closed", string> = {
  applied: "bg-[#efede8]",
  replied: "bg-[#f1f5fc]",
  interviewing: "bg-[#fcf5ee]",
  offer: "bg-[#eff7f2]",
  accepted: "bg-[#eff7f2]",
  rejected: "bg-[#fbf1f0]",
  withdrawn: "bg-[#f4f3f7]",
  closed: "bg-[#f4f3f6]",
};

export function StagePill({ stage, label, className }: { stage: Stage; label?: string; className?: string }) {
  const s = STAGE_STYLE[stage];
  return (
    <span className={clsx("inline-flex h-[22px] items-center gap-1.5 rounded-[5px] px-2 text-[12.5px] leading-none font-medium whitespace-nowrap", s.pill, className)}>
      <span className={clsx("size-1.5 rounded-full", s.dot)} aria-hidden />
      {label ?? STAGE_LABEL[stage]}
    </span>
  );
}

/** Where an outgoing email is: the same soft pill as stages, so the outbox reads like the rest of Applications. */
const DELIVERY_STYLE: Record<ApplicationStatus, { pill: string; dot: string }> = {
  draft: { pill: "bg-[#ebe9e3] text-[#4a463e]", dot: "bg-[#9a958a]" },
  queued: { pill: "bg-[#dfe9fa] text-[#22549b]", dot: "bg-[#4a7fd1]" },
  sending: { pill: "bg-[#dfe9fa] text-[#22549b]", dot: "bg-[#4a7fd1] motion-safe:animate-pulse" },
  sent: { pill: "bg-[#dcf0e4] text-[#1a6641]", dot: "bg-[#2f9a64]" },
  failed: { pill: "bg-[#f8e0dd] text-[#a3332a]", dot: "bg-[#d4544a]" },
};

export function DeliveryPill({ status, className }: { status: ApplicationStatus; className?: string }) {
  const s = DELIVERY_STYLE[status];
  return (
    <span className={clsx("inline-flex h-[22px] items-center gap-1.5 rounded-[5px] px-2 text-[12.5px] leading-none font-medium whitespace-nowrap", s.pill, className)}>
      <span className={clsx("size-1.5 rounded-full", s.dot)} aria-hidden />
      {DELIVERY_LABEL[status]}
    </span>
  );
}
