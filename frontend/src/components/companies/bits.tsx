import clsx from "clsx";
import { scoreTone } from "@/lib/format";
import type { ResearchRecommendation } from "@/lib/types";

/** Soft hues for company initials, picked from the name so a company keeps its color everywhere. */
const HUES = [
  "bg-[#e8e3f6] text-[#4f3f8a]",
  "bg-[#dfe9fa] text-[#22549b]",
  "bg-[#dcf0e4] text-[#1a6641]",
  "bg-[#fae6d2] text-[#8c4a0c]",
  "bg-[#f8e0dd] text-[#a3332a]",
  "bg-[#e3eef0] text-[#2c5d66]",
  "bg-[#f3e6ef] text-[#7d3565]",
  "bg-[#ebe9e3] text-[#4a463e]",
];

function hue(name: string) {
  let h = 0;
  for (const ch of name.toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return HUES[h % HUES.length]!;
}

export function Monogram({ name, size = 28, className }: { name: string; size?: number; className?: string }) {
  const letters =
    name
      .replace(/[^\p{L}\p{N}\s]/gu, "")
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]!.toUpperCase())
      .join("") || "?";
  return (
    <span
      aria-hidden
      className={clsx("inline-grid flex-none place-items-center rounded-md font-semibold", hue(name), className)}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.4) }}
    >
      {letters}
    </span>
  );
}

export function ScorePill({ score, className }: { score: number; className?: string }) {
  const tone = scoreTone(score);
  return (
    <span
      title={`${tone.label}: ${score} of 100`}
      className={clsx(
        "inline-flex h-[22px] min-w-8 items-center justify-center rounded-[5px] px-1.5 text-[12.5px] font-semibold tabular-nums",
        tone.bg,
        tone.text,
        className,
      )}
    >
      {score}
    </span>
  );
}

export const REC_LABEL: Record<ResearchRecommendation, string> = {
  strong_apply: "Strong apply",
  apply: "Apply",
  consider: "Consider",
  avoid: "Avoid",
};
const REC_STYLE: Record<ResearchRecommendation, string> = {
  strong_apply: "bg-[#dcf0e4] text-[#1a6641]",
  apply: "bg-[#e6f3ea] text-[#2a6b47]",
  consider: "bg-[#fae6d2] text-[#8c4a0c]",
  avoid: "bg-[#f8e0dd] text-[#a3332a]",
};

/** The research verdict, as a pill. */
export function RecommendationPill({ value, className }: { value: ResearchRecommendation; className?: string }) {
  return (
    <span
      className={clsx(
        "inline-flex h-[22px] items-center rounded-[5px] px-2 text-[12.5px] font-medium whitespace-nowrap",
        REC_STYLE[value],
        className,
      )}
    >
      {REC_LABEL[value]}
    </span>
  );
}

/** Small round initials for saved contacts, overlapping like Notion's people property. */
export function People({ names, total }: { names: string[]; total: number }) {
  if (total === 0) return <span className="text-faint">—</span>;
  return (
    <span className="inline-flex items-center gap-1.5" title={names.join(", ")}>
      <span className="flex -space-x-1.5">
        {names.map((n) => (
          <span key={n} className={clsx("grid size-5 place-items-center rounded-full text-[10px] font-semibold ring-2 ring-card", hue(n))}>
            {n.trim()[0]?.toUpperCase() ?? "?"}
          </span>
        ))}
      </span>
      {total > names.length && <span className="text-[12.5px] text-muted-foreground">+{total - names.length}</span>}
    </span>
  );
}
