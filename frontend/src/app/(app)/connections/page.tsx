"use client";

import { AtSign, ClipboardPaste, FlaskConical, Inbox, Lock, Mail, RefreshCw, Send, Star, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState, type ComponentType, type ReactNode } from "react";
import useSWR from "swr";
import { FacebookLogo, GmailLogo, InstagramLogo, LinkedInLogo, OutlookLogo, XLogo } from "@/components/brand-icons";
import { useConfirm } from "@/components/confirm";
import { FacebookSources } from "@/components/FacebookSources";
import { Badge, Button, Field, Input, Modal, PageHeader, Skeleton, Toggle, LoadError } from "@/components/kit";
import { useToast } from "@/components/Toast";
import { Button as ShadButton } from "@/components/ui/button";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemSeparator, ItemTitle } from "@/components/ui/item";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { api, errorMessage, fetcher } from "@/lib/api";
import { PROVIDER_LABEL, timeAgo } from "@/lib/format";
import type { Connections, MailAccount } from "@/lib/types";

const ERRORS: Record<string, string> = {
  access_denied: "You cancelled the connection.",
  connection_failed: "The connection failed. Please try again.",
  session_mismatch: "You were signed out during the connection. Please try again.",
  no_email: "That account didn't share an email address.",
};
const CONNECTED: Record<string, string> = { google: "Gmail", microsoft: "Outlook", x: "X", linkedin: "LinkedIn" };

type LogoComponent = ComponentType<{ className?: string }>;

const KNOWN_IMAP: Record<string, string> = {
  "smtp.gmail.com": "imap.gmail.com",
  "smtp.googlemail.com": "imap.gmail.com",
  "smtp.office365.com": "outlook.office365.com",
  "smtp-mail.outlook.com": "outlook.office365.com",
  "smtp.mail.yahoo.com": "imap.mail.yahoo.com",
  "smtp.mail.me.com": "imap.mail.me.com",
  "smtp.aol.com": "imap.aol.com",
};
/** The usual IMAP server for an SMTP server: smtp.example.com becomes imap.example.com. */
const guessImapHost = (smtpHost: string) => {
  const h = smtpHost.trim().toLowerCase();
  return KNOWN_IMAP[h] ?? h.replace(/^(smtp|mail)\./, "imap.");
};

type InboxForm = { host: string; port: string; secure: boolean; password: string };

/** A logo on a neutral tile, the same size everywhere so rows line up. */
function LogoTile({ logo: Logo, icon }: { logo?: LogoComponent; icon?: ReactNode }) {
  return (
    <ItemMedia className="size-10 shrink-0 rounded-lg border border-line bg-card">
      {Logo ? <Logo className="size-5" /> : <span className="text-ink-2 [&_svg]:size-[18px]">{icon}</span>}
    </ItemMedia>
  );
}

function SectionHeading({ title, description }: { title: string; description: string }) {
  return (
    <div className="mb-3">
      <h2 className="text-[16px] font-semibold text-ink">{title}</h2>
      <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>
    </div>
  );
}

function ConnectionsInner() {
  const toast = useToast();
  const confirm = useConfirm();
  const params = useSearchParams();
  const router = useRouter();
  const { data, mutate, error: loadError } = useSWR<Connections>("/connections", fetcher);
  const [smtpOpen, setSmtpOpen] = useState(false);
  const [smtp, setSmtp] = useState({ email: "", displayName: "", host: "", port: "465", secure: true, username: "", password: "" });
  const [smtpInbox, setSmtpInbox] = useState({ enabled: true, host: "", port: "993", secure: true, edited: false });
  const [inboxFor, setInboxFor] = useState<MailAccount | null>(null);
  const [inboxForm, setInboxForm] = useState<InboxForm>({ host: "", port: "993", secure: true, password: "" });
  const [busy, setBusy] = useState<string | null>(null);
  const smtpImapHost = smtpInbox.edited ? smtpInbox.host : guessImapHost(smtp.host);

  const openInboxSettings = (m: MailAccount) => {
    setInboxForm({ host: m.inbox?.host ?? "", port: String(m.inbox?.port ?? 993), secure: m.inbox?.secure ?? true, password: "" });
    setInboxFor(m);
  };

  async function checkReplies(m: MailAccount) {
    setBusy(`inbox-${m.id}`);
    try {
      const r = await api<{ checked: number; found: number }>(`/mail-accounts/${m.id}/inbox/check`, { method: "POST" });
      toast(
        "good",
        r.found
          ? `Found ${r.found} new ${r.found === 1 ? "reply" : "replies"} to your applications.`
          : "No new replies to your applications.",
      );
      await mutate();
    } catch (err) {
      toast("bad", errorMessage(err));
      await mutate();
    } finally {
      setBusy(null);
    }
  }

  useEffect(() => {
    const connected = params.get("connected");
    const error = params.get("error");
    if (connected) toast("good", `${CONNECTED[connected] ?? "Account"} connected.`);
    if (error) toast("bad", ERRORS[error] ?? error);
    if (connected || error) router.replace("/connections");
  }, [params, router, toast]);

  async function act(key: string, fn: () => Promise<unknown>, ok?: string) {
    setBusy(key);
    try {
      await fn();
      if (ok) toast("good", ok);
      await mutate();
    } catch (err) {
      toast("bad", errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  const oauth = (provider: "google" | "microsoft" | "linkedin" | "x") => {
    window.location.href = `/api/oauth/${provider}/start`;
  };
  const configured = (p: keyof Connections["providers"]) => Boolean(data?.providers[p].configured);
  const social = (p: "linkedin" | "x") => data?.social.find((s) => s.provider === p);

  const disconnectMailbox = async (m: MailAccount) => {
    const ok = await confirm({
      title: `Disconnect ${m.email}?`,
      description:
        "Applora can no longer send applications from this mailbox. Auto-apply rules that use it are removed, and drafts that use it will ask you to pick another mailbox.",
      confirmLabel: "Disconnect",
      destructive: true,
    });
    if (ok) await act(`del-${m.id}`, () => api(`/mail-accounts/${m.id}`, { method: "DELETE" }), "Mailbox disconnected.");
  };

  const disconnectSocial = async (provider: "linkedin" | "x") => {
    const name = provider === "x" ? "X" : "LinkedIn";
    const ok = await confirm({
      title: `Disconnect ${name}?`,
      description:
        provider === "x" ? "Searches will stop including hiring posts from your X account." : "Applora forgets your LinkedIn sign-in.",
      confirmLabel: "Disconnect",
      destructive: true,
    });
    if (ok) await act(provider, () => api(`/social/${provider}`, { method: "DELETE" }), `${name} disconnected.`);
  };

  const mailboxLogo = (m: MailAccount): { logo?: LogoComponent; icon?: ReactNode } =>
    m.provider === "gmail"
      ? { logo: GmailLogo }
      : m.provider === "outlook"
        ? { logo: OutlookLogo }
        : { icon: m.displayName?.startsWith("Demo") ? <FlaskConical /> : <Mail /> };

  const oauthMissing = data && (!configured("google") || !configured("microsoft"));

  return (
    <div className="max-w-4xl">
      <PageHeader
        title="Connections"
        description="Connect the mailbox your applications are sent from, and see what each social network lets Applora do."
      />

      {/* ------------------------------------------------------------ mailboxes */}
      <section className="mb-10">
        <SectionHeading
          title="Send applications from"
          description="Applications go out from your own address, so replies come straight to you."
        />

        {!data && loadError ? (
          <LoadError error={loadError} onRetry={() => mutate()} />
        ) : !data ? (
          <Skeleton className="h-36" />
        ) : (
          <div className="overflow-hidden rounded-[var(--radius-card)] border border-line bg-card shadow-[var(--shadow-card)]">
            {data.mailAccounts.length > 0 ? (
              <ItemGroup>
                {data.mailAccounts.map((m, i) => (
                  <div key={m.id}>
                    {i > 0 && <ItemSeparator className="my-0" />}
                    <Item className="flex-wrap rounded-none px-4 py-3.5 sm:flex-nowrap">
                      <LogoTile {...mailboxLogo(m)} />
                      <ItemContent className="min-w-0">
                        <ItemTitle className="flex flex-wrap items-center gap-2">
                          <span className="truncate">{m.email}</span>
                          {m.isDefault && <Badge tone="signal">Default</Badge>}
                        </ItemTitle>
                        <ItemDescription className="line-clamp-none text-[13px]">
                          {PROVIDER_LABEL[m.provider]}
                          {m.displayName ? `, ${m.displayName}` : ""}
                        </ItemDescription>
                        {m.lastError && <p className="mt-1 text-xs text-bad">{m.lastError}</p>}
                        {m.inbox && !m.displayName?.startsWith("Demo") && (
                          <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
                            <Inbox className="size-3.5" />
                            {m.inbox.enabled ? (
                              <>
                                Checks for replies every 15 minutes
                                {m.inbox.checkedAt ? `, last checked ${timeAgo(m.inbox.checkedAt)}` : ", first check starting"}.
                              </>
                            ) : (
                              "Not checking for replies."
                            )}
                            <ShadButton variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => openInboxSettings(m)}>
                              {m.inbox.enabled ? "Settings" : "Turn on"}
                            </ShadButton>
                          </p>
                        )}
                        {m.inbox?.enabled && m.inbox.error && <p className="mt-1 text-xs text-bad">{m.inbox.error}</p>}
                      </ItemContent>
                      <ItemActions className="ml-auto w-full justify-end gap-1.5 sm:w-auto">
                        {m.inbox?.enabled && (
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={<RefreshCw className="size-3.5" />}
                            loading={busy === `inbox-${m.id}`}
                            onClick={() => checkReplies(m)}
                          >
                            Check replies
                          </Button>
                        )}
                        <Button
                          size="sm"
                          icon={<Send className="size-3.5" />}
                          loading={busy === `test-${m.id}`}
                          onClick={() =>
                            act(
                              `test-${m.id}`,
                              () => api(`/mail-accounts/${m.id}/test`, { method: "POST" }),
                              `Test email sent to ${m.email}.`,
                            )
                          }
                        >
                          Send test
                        </Button>
                        {!m.isDefault && (
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={<Star className="size-3.5" />}
                            loading={busy === `def-${m.id}`}
                            onClick={() =>
                              act(
                                `def-${m.id}`,
                                () => api(`/mail-accounts/${m.id}`, { method: "PATCH", body: { isDefault: true } }),
                                `${m.email} is now your default.`,
                              )
                            }
                          >
                            Make default
                          </Button>
                        )}
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <ShadButton
                              variant="ghost"
                              size="icon-sm"
                              className="text-bad hover:bg-bad-soft hover:text-bad"
                              aria-label={`Disconnect ${m.email}`}
                              disabled={busy === `del-${m.id}`}
                              onClick={() => disconnectMailbox(m)}
                            >
                              <Trash2 className="size-3.5" />
                            </ShadButton>
                          </TooltipTrigger>
                          <TooltipContent>Disconnect</TooltipContent>
                        </Tooltip>
                      </ItemActions>
                    </Item>
                  </div>
                ))}
              </ItemGroup>
            ) : (
              <div className="px-5 py-6">
                <p className="text-[15px] font-medium text-ink">No mailbox connected yet</p>
                <p className="mt-0.5 text-sm text-muted-foreground">
                  Connect one to send applications. Gmail and Outlook only ever get permission to send. An SMTP mailbox can also check its
                  inbox for replies.
                </p>
              </div>
            )}

            <div className="border-t border-line bg-paper/60 px-4 py-3.5">
              <p className="mb-2.5 text-[13px] font-medium text-ink-2">
                {data.mailAccounts.length ? "Add another mailbox" : "Connect a mailbox"}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button disabled={!configured("google")} onClick={() => oauth("google")} icon={<GmailLogo className="size-4" />}>
                  Connect Gmail
                </Button>
                <Button disabled={!configured("microsoft")} onClick={() => oauth("microsoft")} icon={<OutlookLogo className="size-4" />}>
                  Connect Outlook
                </Button>
                <Button onClick={() => setSmtpOpen(true)} icon={<AtSign className="size-4" />}>
                  Other email (SMTP)
                </Button>
                {data.demoMailboxAvailable && (
                  <Button
                    variant="ghost"
                    loading={busy === "demo"}
                    onClick={() =>
                      act("demo", () => api("/mail-accounts/demo", { method: "POST" }), "Demo mailbox added. Its emails appear in Mailpit.")
                    }
                    icon={<FlaskConical className="size-4" />}
                  >
                    Demo mailbox
                  </Button>
                )}
              </div>
              {oauthMissing && (
                <p className="mt-2.5 text-xs text-muted-foreground">
                  {!configured("google") && !configured("microsoft")
                    ? "Gmail and Outlook sign-in aren't set up on this server yet."
                    : !configured("google")
                      ? "Gmail sign-in isn't set up on this server yet."
                      : "Outlook sign-in isn't set up on this server yet."}{" "}
                  You can still use any address through SMTP.
                </p>
              )}
            </div>
          </div>
        )}
      </section>

      {/* ------------------------------------------------------------ social */}
      <section className="mb-8">
        <SectionHeading title="Social networks" description="What each network allows apps to do is different. Here is what works today." />
        {!data && loadError ? null : !data ? (
          <Skeleton className="h-64" />
        ) : (
          <div className="overflow-hidden rounded-[var(--radius-card)] border border-line bg-card shadow-[var(--shadow-card)]">
            <ItemGroup>
              <Item className="flex-wrap rounded-none px-4 py-3.5 sm:flex-nowrap">
                <LogoTile logo={XLogo} />
                <ItemContent className="min-w-0">
                  <ItemTitle className="flex flex-wrap items-center gap-2">
                    X (Twitter) <Badge tone="good">Searches posts</Badge>
                  </ItemTitle>
                  <ItemDescription className="line-clamp-none text-[13px]">
                    {social("x") ? `Connected as ${social("x")!.handle}. ` : ""}
                    Each search includes recent &quot;we&apos;re hiring&quot; posts for your roles.
                  </ItemDescription>
                </ItemContent>
                <ItemActions className="ml-auto w-full justify-end sm:w-auto">
                  {social("x") ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-bad hover:bg-bad-soft"
                      loading={busy === "x"}
                      onClick={() => disconnectSocial("x")}
                    >
                      Disconnect
                    </Button>
                  ) : (
                    <Button size="sm" disabled={!configured("x")} onClick={() => oauth("x")} icon={<XLogo className="size-3.5" />}>
                      {configured("x") ? "Connect X" : "Not set up yet"}
                    </Button>
                  )}
                </ItemActions>
              </Item>

              <ItemSeparator className="my-0" />
              <Item className="flex-wrap rounded-none px-4 py-3.5 sm:flex-nowrap">
                <LogoTile logo={LinkedInLogo} />
                <ItemContent className="min-w-0">
                  <ItemTitle className="flex flex-wrap items-center gap-2">
                    LinkedIn <Badge tone="info">Profile only</Badge>
                  </ItemTitle>
                  <ItemDescription className="line-clamp-none text-[13px]">
                    {social("linkedin") ? `Connected as ${social("linkedin")!.handle}. ` : ""}
                    LinkedIn shares only your name and email with apps. Its job posts still reach you through Google Jobs.
                  </ItemDescription>
                </ItemContent>
                <ItemActions className="ml-auto w-full justify-end sm:w-auto">
                  {social("linkedin") ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-bad hover:bg-bad-soft"
                      loading={busy === "linkedin"}
                      onClick={() => disconnectSocial("linkedin")}
                    >
                      Disconnect
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      disabled={!configured("linkedin")}
                      onClick={() => oauth("linkedin")}
                      icon={<LinkedInLogo className="size-3.5" />}
                    >
                      {configured("linkedin") ? "Connect LinkedIn" : "Not set up yet"}
                    </Button>
                  )}
                </ItemActions>
              </Item>

              <ItemSeparator className="my-0" />
              <Item className="flex-wrap rounded-none px-4 py-3.5 sm:flex-nowrap">
                <LogoTile logo={FacebookLogo} />
                <ItemContent className="min-w-0">
                  <ItemTitle className="flex flex-wrap items-center gap-2">
                    Facebook <Badge tone="good">Pages and groups</Badge>
                  </ItemTitle>
                  <ItemDescription className="line-clamp-none text-[13px]">
                    Follow public Pages, and forward group post emails. Applora checks every post and keeps real openings for your roles,
                    with their deadline.
                  </ItemDescription>
                </ItemContent>
                <ItemActions className="ml-auto w-full justify-end sm:w-auto">
                  <ShadButton variant="outline" size="sm" asChild>
                    <a href="#facebook">Set up</a>
                  </ShadButton>
                </ItemActions>
              </Item>

              <ItemSeparator className="my-0" />
              <Item className="flex-wrap rounded-none px-4 py-3.5 sm:flex-nowrap">
                <LogoTile logo={InstagramLogo} />
                <ItemContent className="min-w-0">
                  <ItemTitle className="flex flex-wrap items-center gap-2">
                    Instagram <Badge>Paste posts</Badge>
                  </ItemTitle>
                  <ItemDescription className="line-clamp-none text-[13px]">
                    Instagram only allows hashtag search for approved business apps. Paste hiring posts instead.
                  </ItemDescription>
                </ItemContent>
                <ItemActions className="ml-auto w-full justify-end sm:w-auto">
                  <ShadButton variant="outline" size="sm" asChild>
                    <Link href="/jobs?import=1">
                      <ClipboardPaste className="size-3.5" />
                      Import a post
                    </Link>
                  </ShadButton>
                </ItemActions>
              </Item>
            </ItemGroup>
          </div>
        )}
      </section>

      {/* ------------------------------------------------------------ facebook */}
      <section id="facebook" className="mb-8 scroll-mt-6">
        <SectionHeading
          title="Facebook job posts"
          description="Two ways to get Facebook posts in automatically, both within Meta's rules."
        />
        <FacebookSources />
      </section>

      <p className="flex items-start gap-2 text-xs text-muted-foreground">
        <Lock className="mt-px size-3.5 shrink-0" />
        Sign-in tokens and mail passwords are stored encrypted, and you can disconnect any of them here at any time.
      </p>

      <Modal
        open={smtpOpen}
        onClose={() => setSmtpOpen(false)}
        title="Add an SMTP mailbox"
        description="Applora signs in to check the details before saving. Use an app password, not your main password."
        footer={
          <>
            <Button variant="ghost" onClick={() => setSmtpOpen(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              form="smtp-form"
              variant="primary"
              loading={busy === "smtp"}
              disabled={!smtp.email || !smtp.host || !smtp.username || !smtp.password || (smtpInbox.enabled && !smtpImapHost)}
            >
              Test and connect
            </Button>
          </>
        }
      >
        <form
          id="smtp-form"
          className="grid gap-4 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            void act(
              "smtp",
              async () => {
                await api("/mail-accounts/smtp", {
                  body: {
                    ...smtp,
                    port: Number(smtp.port),
                    displayName: smtp.displayName || null,
                    inbox: smtpInbox.enabled ? { host: smtpImapHost, port: Number(smtpInbox.port), secure: smtpInbox.secure } : null,
                  },
                });
                setSmtpOpen(false);
              },
              smtpInbox.enabled ? "Mailbox connected. Applora will check it for replies." : "Mailbox connected.",
            );
          }}
        >
          <div className="sm:col-span-2">
            <Field label="Email address">
              {(id) => (
                <Input
                  id={id}
                  type="email"
                  value={smtp.email}
                  onChange={(e) => setSmtp({ ...smtp, email: e.target.value, username: smtp.username || e.target.value })}
                  placeholder="you@yourdomain.com"
                  autoFocus
                />
              )}
            </Field>
          </div>
          <Field label="SMTP server">
            {(id) => (
              <Input id={id} value={smtp.host} onChange={(e) => setSmtp({ ...smtp, host: e.target.value })} placeholder="smtp.zoho.com" />
            )}
          </Field>
          <Field label="Port">
            {(id) => (
              <Input
                id={id}
                inputMode="numeric"
                value={smtp.port}
                onChange={(e) => setSmtp({ ...smtp, port: e.target.value, secure: e.target.value === "465" })}
              />
            )}
          </Field>
          <Field label="Username">
            {(id) => (
              <Input id={id} value={smtp.username} onChange={(e) => setSmtp({ ...smtp, username: e.target.value })} autoComplete="off" />
            )}
          </Field>
          <Field label="App password">
            {(id) => (
              <Input
                id={id}
                type="password"
                value={smtp.password}
                onChange={(e) => setSmtp({ ...smtp, password: e.target.value })}
                autoComplete="new-password"
              />
            )}
          </Field>
          <div className="sm:col-span-2">
            <Toggle
              checked={smtp.secure}
              onChange={(v) => setSmtp({ ...smtp, secure: v })}
              label="Use SSL/TLS"
              description="On for port 465. Off for 587, which upgrades with STARTTLS."
            />
          </div>
          <div className="border-t border-line pt-4 sm:col-span-2">
            <Toggle
              checked={smtpInbox.enabled}
              onChange={(v) => setSmtpInbox({ ...smtpInbox, enabled: v })}
              label="Check this inbox for replies"
              description="Signs in over IMAP with the same app password. Only emails that answer your applications are saved; the rest of your inbox is never stored or marked as read."
            />
          </div>
          {smtpInbox.enabled && (
            <>
              <Field label="IMAP server">
                {(id) => (
                  <Input
                    id={id}
                    value={smtpImapHost}
                    onChange={(e) => setSmtpInbox({ ...smtpInbox, host: e.target.value, edited: true })}
                    placeholder="imap.zoho.com"
                  />
                )}
              </Field>
              <Field label="IMAP port">
                {(id) => (
                  <Input
                    id={id}
                    inputMode="numeric"
                    value={smtpInbox.port}
                    onChange={(e) => setSmtpInbox({ ...smtpInbox, port: e.target.value, secure: e.target.value === "993" })}
                  />
                )}
              </Field>
            </>
          )}
          <p className="text-xs text-muted-foreground sm:col-span-2">
            For Gmail or Outlook, the Connect buttons are simpler and don&apos;t need a password.
          </p>
        </form>
      </Modal>

      <Modal
        open={!!inboxFor}
        onClose={() => setInboxFor(null)}
        title="Check for replies"
        description={
          inboxFor ? `Applora signs in to ${inboxFor.email} over IMAP and saves only emails that answer your applications.` : undefined
        }
        footer={
          <>
            {inboxFor?.inbox?.enabled && (
              <Button
                variant="ghost"
                className="mr-auto text-bad"
                loading={busy === "inbox-off"}
                onClick={() =>
                  act(
                    "inbox-off",
                    async () => {
                      await api(`/mail-accounts/${inboxFor.id}/inbox`, { method: "PUT", body: { enabled: false } });
                      setInboxFor(null);
                    },
                    "Stopped checking for replies.",
                  )
                }
              >
                Turn off
              </Button>
            )}
            <Button variant="ghost" onClick={() => setInboxFor(null)}>
              Cancel
            </Button>
            <Button
              type="submit"
              form="inbox-form"
              variant="primary"
              loading={busy === "inbox-save"}
              disabled={!inboxForm.host || !inboxForm.port}
            >
              Test and save
            </Button>
          </>
        }
      >
        <form
          id="inbox-form"
          className="grid gap-4 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!inboxFor) return;
            void act(
              "inbox-save",
              async () => {
                await api(`/mail-accounts/${inboxFor.id}/inbox`, {
                  method: "PUT",
                  body: {
                    enabled: true,
                    host: inboxForm.host,
                    port: Number(inboxForm.port),
                    secure: inboxForm.secure,
                    ...(inboxForm.password ? { password: inboxForm.password } : {}),
                  },
                });
                setInboxFor(null);
              },
              "Reply checking is on. The first check is running now.",
            );
          }}
        >
          <Field label="IMAP server">
            {(id) => (
              <Input
                id={id}
                value={inboxForm.host}
                onChange={(e) => setInboxForm({ ...inboxForm, host: e.target.value })}
                placeholder="imap.gmail.com"
                autoFocus
              />
            )}
          </Field>
          <Field label="Port">
            {(id) => (
              <Input
                id={id}
                inputMode="numeric"
                value={inboxForm.port}
                onChange={(e) => setInboxForm({ ...inboxForm, port: e.target.value, secure: e.target.value === "993" })}
              />
            )}
          </Field>
          <div className="sm:col-span-2">
            <Field label="App password" hint="Leave empty to use the one you saved for sending.">
              {(id) => (
                <Input
                  id={id}
                  type="password"
                  value={inboxForm.password}
                  onChange={(e) => setInboxForm({ ...inboxForm, password: e.target.value })}
                  autoComplete="new-password"
                />
              )}
            </Field>
          </div>
          <div className="sm:col-span-2">
            <Toggle
              checked={inboxForm.secure}
              onChange={(v) => setInboxForm({ ...inboxForm, secure: v })}
              label="Use SSL/TLS"
              description="On for port 993. Off for 143, which upgrades with STARTTLS."
            />
          </div>
        </form>
      </Modal>
    </div>
  );
}

export default function ConnectionsPage() {
  return (
    <Suspense>
      <ConnectionsInner />
    </Suspense>
  );
}
