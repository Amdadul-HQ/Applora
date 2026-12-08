"use client";

import { Select } from "@/components/kit";
import { ALL_STAGES, STAGE_LABEL } from "@/lib/format";
import type { Stage } from "@/lib/types";

/** A plain select, so changing a stage works with a keyboard, a screen reader and on touch screens, not only by dragging. */
export function StagePicker({
  id,
  value,
  onChange,
  label,
  className,
  disabled,
}: {
  id?: string;
  value: Stage;
  onChange: (s: Stage) => void;
  label: string;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <Select
      id={id}
      aria-label={id ? undefined : label}
      value={value}
      onChange={(e) => onChange(e.target.value as Stage)}
      className={className}
      disabled={disabled}
    >
      {ALL_STAGES.map((s) => (
        <option key={s} value={s}>
          {STAGE_LABEL[s]}
        </option>
      ))}
    </Select>
  );
}
