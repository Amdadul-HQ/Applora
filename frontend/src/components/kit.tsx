"use client";

/**
 * Applora's shared UI, built on shadcn/ui components (components/ui).
 * Pages use these so spacing and wording stay consistent across the app.
 */
import { cn } from "@/lib/utils";
import { CloudOff, RotateCw, TriangleAlert } from "lucide-react";
import { useId, useState, type ComponentProps, type ReactNode } from "react";
import { ApiError } from "@/lib/api";
import { Alert, AlertDescription } from "./ui/alert";
import { Badge as ShadBadge } from "./ui/badge";
import { Button as ShadButton } from "./ui/button";
import { Card as ShadCard } from "./ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";
import { Empty as ShadEmpty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "./ui/empty";
import { Field as ShadField, FieldDescription, FieldError, FieldLabel } from "./ui/field";
import { Input as ShadInput } from "./ui/input";
import { Label } from "./ui/label";
import { NativeSelect } from "./ui/native-select";
import { Progress } from "./ui/progress";
import { Skeleton as ShadSkeleton } from "./ui/skeleton";
import { Spinner } from "./ui/spinner";
import { Switch } from "./ui/switch";
import { Textarea as ShadTextarea } from "./ui/textarea";

// ---------------------------------------------------------------- button

const VARIANT = { primary: "default", secondary: "outline", ghost: "ghost", danger: "destructive", dark: "dark" } as const;
const SIZE = { sm: "sm", md: "default", lg: "lg" } as const;

type ButtonProps = Omit<ComponentProps<typeof ShadButton>, "variant" | "size"> & {
  variant?: keyof typeof VARIANT;
  size?: keyof typeof SIZE;
  loading?: boolean;
  icon?: ReactNode;
};

export function Button({ variant = "secondary", size = "md", loading, icon, children, disabled, ...rest }: ButtonProps) {
  return (
    <ShadButton variant={VARIANT[variant]} size={SIZE[size]} disabled={disabled || loading} {...rest}>
      {loading ? <Spinner /> : icon}
      {children}
    </ShadButton>
  );
}

// ---------------------------------------------------------------- form fields

export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: ReactNode;
  error?: string;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <ShadField data-invalid={error ? true : undefined} className="gap-1.5">
      <FieldLabel htmlFor={id} className="text-[13px] font-medium text-ink-2">
        {label}
      </FieldLabel>
      {children(id)}
      {error ? (
        <FieldError className="text-xs">{error}</FieldError>
      ) : hint ? (
        <FieldDescription className="text-xs text-faint">{hint}</FieldDescription>
      ) : null}
    </ShadField>
  );
}

/** Fields are full width unless the caller sets a width class. */
const width = (className?: string) => (/(^|\s)(min-|max-)?w-/.test(className ?? "") ? null : "w-full");

export function Input({ className, ...rest }: ComponentProps<typeof ShadInput>) {
  return <ShadInput className={cn(width(className), className)} {...rest} />;
}

export function Textarea({ className, ...rest }: ComponentProps<typeof ShadTextarea>) {
  return <ShadTextarea className={cn(width(className), className)} {...rest} />;
}

/** shadcn's native select, so pages keep using plain <option> children. */
export function Select({ className, ...rest }: ComponentProps<typeof NativeSelect>) {
  return <NativeSelect className={cn(width(className), className)} {...rest} />;
}

export function Toggle({
  checked,
  onChange,
  label,
  description,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  description?: string;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className={cn("flex items-start gap-3", disabled && "opacity-60")}>
      <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} className="mt-0.5 data-[state=checked]:bg-signal" />
      <Label htmlFor={id} className="block cursor-pointer font-normal">
        <span className="block text-sm font-medium text-ink">{label}</span>
        {description && <span className="block text-xs text-muted-foreground">{description}</span>}
      </Label>
    </div>
  );
}

// ---------------------------------------------------------------- display

export function Card({ className, children, ...rest }: ComponentProps<typeof ShadCard>) {
  return (
    <ShadCard className={className} {...rest}>
      {children}
    </ShadCard>
  );
}

type Tone = "neutral" | "good" | "warn" | "bad" | "info" | "signal" | "dark";

export function Badge({ tone = "neutral", children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return (
    <ShadBadge variant={tone} className={className}>
      {children}
    </ShadBadge>
  );
}

export function PageHeader({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        <h1 className="font-display text-[34px] leading-none tracking-tight text-ink">{title}</h1>
        {description && <p className="mt-2 max-w-2xl text-sm text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Empty({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <ShadEmpty className="rounded-[var(--radius-card)] border border-dashed border-line-strong bg-card/60 py-14">
      <EmptyHeader>
        <EmptyMedia variant="icon" className="size-12 rounded-full bg-signal-soft text-signal">
          {icon}
        </EmptyMedia>
        <EmptyTitle className="text-base font-semibold text-ink">{title}</EmptyTitle>
        {description && <EmptyDescription className="text-sm text-muted-foreground">{description}</EmptyDescription>}
      </EmptyHeader>
      {action && <EmptyContent>{action}</EmptyContent>}
    </ShadEmpty>
  );
}

export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  wide,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={cn("flex max-h-[92vh] flex-col gap-0 overflow-hidden p-0", wide ? "sm:max-w-3xl" : "sm:max-w-lg")}>
        <DialogHeader className="border-b border-line px-6 py-4 pr-12 text-left">
          <DialogTitle className="text-lg font-semibold text-ink">{title}</DialogTitle>
          {description ? (
            <DialogDescription className="text-sm text-muted-foreground">{description}</DialogDescription>
          ) : (
            <DialogDescription className="sr-only">{title}</DialogDescription>
          )}
        </DialogHeader>
        <div className="overflow-y-auto px-6 py-5">{children}</div>
        {footer && (
          <DialogFooter className="m-0 flex-row flex-wrap justify-end gap-2 rounded-none border-t border-line bg-paper/60 px-6 py-3.5">
            {footer}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <ShadSkeleton className={cn("rounded-lg bg-[#ecebe6]", className)} />;
}

export function Meter({ value, max, label }: { value: number; max: number; label: string }) {
  const pct = max <= 0 ? 100 : Math.min(100, Math.round((value / max) * 100));
  return (
    <div>
      <div className="mb-1.5 flex justify-between text-[13px]">
        <span className="text-ink-2">{label}</span>
        <span className="font-mono text-muted-foreground">
          {value} / {max}
        </span>
      </div>
      <Progress
        value={pct}
        aria-label={label}
        className={cn(
          "h-1.5 bg-paper ring-1 ring-line ring-inset",
          pct >= 90
            ? "*:data-[slot=progress-indicator]:bg-bad"
            : pct >= 70
              ? "*:data-[slot=progress-indicator]:bg-warn"
              : "*:data-[slot=progress-indicator]:bg-ink",
        )}
      />
    </div>
  );
}

export function Callout({
  tone = "info",
  icon,
  children,
  action,
}: {
  tone?: "info" | "warn" | "signal" | "good";
  icon?: ReactNode;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <Alert
      className={cn(
        "flex flex-wrap items-center gap-3 rounded-xl border-0 px-4 py-3 text-sm",
        tone === "info" && "bg-info-soft text-[#1f3f8f]",
        tone === "warn" && "bg-warn-soft text-[#7a4c06]",
        tone === "signal" && "bg-signal-soft text-[#8f2a10]",
        tone === "good" && "bg-good-soft text-[#0b5a40]",
      )}
    >
      {icon && <span className="shrink-0">{icon}</span>}
      <AlertDescription className="min-w-0 flex-1 text-inherit">{children}</AlertDescription>
      {action}
    </Alert>
  );
}

// ---------------------------------------------------------------- load error

/** What went wrong, in words a job seeker can act on. */
export function describeLoadError(error: unknown): { offline: boolean; title: string; description: string } {
  const status = error instanceof ApiError ? error.status : 0;
  if (status === 0) return { offline: true, title: "Can't reach Applora", description: "Check your internet connection, then try again." };
  if (status >= 500)
    return { offline: true, title: "Applora is having trouble", description: "This is on our side, not yours. Try again in a moment." };
  if (status === 404) return { offline: false, title: "Not found", description: "It may have been deleted, or the link is wrong." };
  return {
    offline: false,
    title: "This page couldn't load",
    description: error instanceof Error ? error.message : "Something went wrong.",
  };
}

/** Shown in place of a page's content when its data fails to load, so the user is never left looking at a skeleton. */
export function LoadError({ error, onRetry, compact }: { error: unknown; onRetry: () => unknown; compact?: boolean }) {
  const [busy, setBusy] = useState(false);
  const { offline, title, description } = describeLoadError(error);
  const retry = async () => {
    setBusy(true);
    try {
      await onRetry();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      role="alert"
      className={cn(
        "flex flex-col items-center rounded-[var(--radius-card)] border border-line-strong bg-card text-center",
        compact ? "gap-2 px-4 py-6" : "gap-3 px-6 py-14",
      )}
    >
      <span className="grid size-11 place-items-center rounded-full bg-bad-soft text-bad">
        {offline ? <CloudOff className="size-5" /> : <TriangleAlert className="size-5" />}
      </span>
      <div>
        <p className="font-semibold text-ink">{title}</p>
        <p className="mt-1 text-sm text-muted-foreground">{description}</p>
      </div>
      <Button size="sm" icon={<RotateCw className="size-3.5" />} onClick={retry} loading={busy}>
        Try again
      </Button>
    </div>
  );
}
