"use client";

import { RotateCw, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useEffect } from "react";
import { Button } from "@/components/kit";
import { Button as ShadButton } from "@/components/ui/button";
import { reportClientError } from "@/lib/api";

/** Shown inside the app frame when a page crashes while rendering. The sidebar stays usable. */
export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
    reportClientError(error);
  }, [error]);
  return (
    <div
      role="alert"
      className="flex flex-col items-center gap-3 rounded-[var(--radius-card)] border border-line-strong bg-card px-6 py-14 text-center"
    >
      <span className="grid size-11 place-items-center rounded-full bg-bad-soft text-bad">
        <TriangleAlert className="size-5" />
      </span>
      <div>
        <h1 className="font-semibold text-ink">Something on this page broke</h1>
        <p className="mt-1 text-sm text-muted-foreground">Your data is safe. Try again, or go back to the dashboard.</p>
      </div>
      <div className="flex gap-2">
        <Button size="sm" icon={<RotateCw className="size-3.5" />} onClick={reset}>
          Try again
        </Button>
        <ShadButton size="sm" variant="ghost" asChild>
          <Link href="/dashboard">Dashboard</Link>
        </ShadButton>
      </div>
      {error.digest && <p className="text-xs text-muted-foreground">Reference: {error.digest}</p>}
    </div>
  );
}
