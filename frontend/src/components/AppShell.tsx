"use client";

import clsx from "clsx";
import {
  BarChart3,
  Bot,
  BriefcaseBusiness,
  Building2,
  CreditCard,
  FileText,
  KeyRound,
  LayoutDashboard,
  LogOut,
  MailCheck,
  Menu,
  Plug,
  Send,
  Settings,
  ShieldCheck,
  Target,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { useSWRConfig } from "swr";
import { api, ApiError, errorMessage } from "@/lib/api";
import { useMe } from "@/lib/hooks";
import { Logo } from "./Logo";
import { Badge, Button, Callout, LoadError, Skeleton } from "./kit";
import { useToast } from "./Toast";
import { Button as ShadButton } from "./ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "./ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

const NAV = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/jobs", label: "Jobs", icon: BriefcaseBusiness },
  { href: "/roles", label: "Roles", icon: Target },
  { href: "/resumes", label: "CVs", icon: FileText },
  { href: "/applications", label: "Applications", icon: Send },
  { href: "/companies", label: "Companies", icon: Building2 },
  { href: "/auto-apply", label: "Auto-apply", icon: Bot, pro: true },
  { href: "/research", label: "Research", icon: BarChart3, pro: true },
  { href: "/connections", label: "Connections", icon: Plug },
  { href: "/api-keys", label: "API keys", icon: KeyRound },
];
const FOOT = [
  { href: "/billing", label: "Plan & billing", icon: CreditCard },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function AppShell({ children }: { children: ReactNode }) {
  const { data: me, error, mutate: retryMe } = useMe();
  const signedOut = error instanceof ApiError && error.status === 401;
  const pathname = usePathname();
  const router = useRouter();
  const { mutate } = useSWRConfig();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (signedOut) router.replace(`/login?next=${encodeURIComponent(pathname + window.location.search)}`);
  }, [signedOut, pathname, router]);
  useEffect(() => setOpen(false), [pathname]);

  async function logout() {
    await api("/auth/logout", { method: "POST" }).catch(() => undefined);
    await mutate(() => true, undefined, { revalidate: false });
    router.replace("/login");
  }

  const link = (item: (typeof NAV)[number] | (typeof FOOT)[number]) => {
    const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
    const Icon = item.icon;
    return (
      <Link
        key={item.href}
        href={item.href}
        className={clsx(
          "group flex items-center gap-3 rounded-lg px-3 py-2 text-[14px] transition-colors",
          active ? "bg-white/10 font-medium text-white" : "text-white/65 hover:bg-white/5 hover:text-white",
        )}
      >
        <Icon className={clsx("size-[18px]", active ? "text-signal" : "text-white/45 group-hover:text-white/80")} />
        <span className="flex-1">{item.label}</span>
        {"pro" in item && item.pro && me?.user.plan !== "pro" && (
          <span className="rounded bg-signal/20 px-1.5 py-px text-[10px] font-semibold tracking-wide text-[#ff9b80]">PRO</span>
        )}
      </Link>
    );
  };

  const sidebar = (
    <div className="flex h-full flex-col bg-night px-3 py-5">
      <div className="mb-7 px-2">
        <Logo href="/dashboard" dark />
      </div>
      <nav className="flex-1 space-y-0.5">{NAV.map(link)}</nav>
      <div className="space-y-0.5 border-t border-white/10 pt-3">
        {me?.user.isAdmin && link({ href: "/admin", label: "Admin", icon: ShieldCheck })}
        {FOOT.map(link)}
      </div>
      <div className="mt-3 flex items-center gap-3 rounded-xl bg-night-2 px-3 py-3">
        {me ? (
          <>
            <div className="grid size-9 shrink-0 place-items-center rounded-full bg-signal/90 text-sm font-semibold text-white">
              {me.user.name.slice(0, 1).toUpperCase()}
            </div>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium text-white">{me.user.name}</div>
              <div className="truncate text-xs text-white/50">{me.user.email}</div>
            </div>
            <Tooltip>
              <TooltipTrigger asChild>
                <ShadButton
                  variant="ghost"
                  size="icon-sm"
                  onClick={logout}
                  className="text-white/50 hover:bg-white/10 hover:text-white"
                  aria-label="Log out"
                >
                  <LogOut className="size-4" />
                </ShadButton>
              </TooltipTrigger>
              <TooltipContent>Log out</TooltipContent>
            </Tooltip>
          </>
        ) : (
          <Skeleton className="h-9 w-full opacity-20" />
        )}
      </div>
    </div>
  );

  return (
    <div className="min-h-screen lg:pl-64">
      <aside className="fixed inset-y-0 left-0 hidden w-64 lg:block">{sidebar}</aside>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent
          side="left"
          className="w-72 gap-0 border-0 bg-night p-0 text-white sm:max-w-72 [&>button]:text-white [&>button]:hover:bg-white/10"
        >
          <SheetTitle className="sr-only">Menu</SheetTitle>
          <SheetDescription className="sr-only">Applora navigation</SheetDescription>
          {sidebar}
        </SheetContent>
      </Sheet>
      <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-line bg-paper/85 px-4 backdrop-blur lg:hidden">
        <ShadButton variant="ghost" size="icon-sm" onClick={() => setOpen(true)} aria-label="Open menu">
          <Menu className="size-5" />
        </ShadButton>
        <Logo href="/dashboard" />
        {me && (
          <Badge tone={me.user.plan === "pro" ? "signal" : "neutral"} className="ml-auto">
            {me.user.plan === "pro" ? "Pro" : "Free"}
          </Badge>
        )}
      </header>
      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-8 lg:py-10">
        {me && !me.user.emailVerified && <VerifyBanner email={me.user.email} />}
        {me ? children : error && !signedOut ? <LoadError error={error} onRetry={() => retryMe()} /> : <ShellSkeleton />}
      </main>
    </div>
  );
}

/** Until the email is confirmed, mailboxes, API keys and the forwarding address stay locked. */
function VerifyBanner({ email }: { email: string }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  async function resend() {
    setBusy(true);
    try {
      const r = await api<{ mailpit?: boolean }>("/me/verify-email/resend", { method: "POST" });
      toast(
        "good",
        r.mailpit
          ? "Sent. On this local server it goes to Mailpit at http://localhost:8025, not your real inbox."
          : `Sent. Check ${email}, including the spam folder.`,
      );
    } catch (err) {
      toast("bad", errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mb-6">
      <Callout
        tone="warn"
        icon={<MailCheck className="size-4" />}
        action={
          <Button size="sm" onClick={resend} loading={busy}>
            Send the link again
          </Button>
        }
      >
        <strong className="font-semibold">Confirm your email.</strong> We sent a link to {email}. You&apos;ll need it before connecting a
        mailbox or saving API keys.
      </Callout>
    </div>
  );
}

function ShellSkeleton() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-9 w-64" />
      <div className="grid gap-4 sm:grid-cols-3">
        <Skeleton className="h-28" />
        <Skeleton className="h-28" />
        <Skeleton className="h-28" />
      </div>
      <Skeleton className="h-72" />
    </div>
  );
}
