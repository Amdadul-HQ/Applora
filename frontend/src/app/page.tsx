import { ArrowRight, Bot, Check, ClipboardPaste, FileStack, Globe2, Mail, Search, ShieldCheck, Sparkles, Wallet } from "lucide-react";
import Link from "next/link";
import { Logo } from "@/components/Logo";

const FEATURES = [
  {
    icon: Search,
    title: "Every hiring post for your role",
    body: "Google Jobs, LinkedIn, Indeed, Glassdoor, Adzuna and X, searched for each role you add and refreshed every few hours.",
  },
  {
    icon: Wallet,
    title: "Salary up front",
    body: "Posted pay when the employer lists it, and a clearly labelled estimate when they don't. Compared with your minimum in your currency.",
  },
  {
    icon: Sparkles,
    title: "AI company research",
    body: "News, reviews, pay, interview process, red flags and a fit verdict for your CV, with sources you can check.",
  },
  {
    icon: FileStack,
    title: "A CV for every role",
    body: "Upload several CVs. Applora scores jobs against the right one and attaches it when you apply.",
  },
  {
    icon: Mail,
    title: "Apply from your own inbox",
    body: "Send from Gmail, Outlook or any SMTP mailbox. Replies come straight to you, not to us.",
  },
  {
    icon: Bot,
    title: "Auto-apply, with brakes",
    body: "Drafts tailored emails for your best matches and sends them after your approval, within a daily limit.",
  },
];

export default function Landing() {
  return (
    <div className="bg-paper">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-5 py-5">
        <Logo />
        <nav className="flex items-center gap-2 text-sm">
          <a href="#pricing" className="hidden rounded-lg px-3 py-2 text-ink-2 hover:bg-black/5 sm:block">
            Pricing
          </a>
          <Link href="/login" className="rounded-lg px-3 py-2 text-ink-2 hover:bg-black/5">
            Log in
          </Link>
          <Link href="/register" className="rounded-lg bg-ink px-4 py-2 font-medium text-white hover:bg-ink-2">
            Start free
          </Link>
        </nav>
      </header>

      <section className="mx-auto max-w-6xl px-5 pt-14 pb-20 sm:pt-20">
        <div className="max-w-3xl">
          <span className="inline-flex items-center gap-2 rounded-full border border-line-strong bg-card px-3 py-1 text-[12.5px] text-ink-2">
            <span className="size-1.5 rounded-full bg-signal" /> Your job search, on autopilot
          </span>
          <h1 className="mt-6 font-display text-[54px] leading-[0.98] tracking-tight text-ink sm:text-[76px]">
            Tell us the role.
            <br />
            <em className="text-signal">We find the hiring posts.</em>
          </h1>
          <p className="mt-6 max-w-xl text-[17px] leading-relaxed text-muted-foreground">
            Applora searches the web for jobs that match each role you want, shows the salary, researches the company with AI, and applies
            from your own email with the right CV attached.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link
              href="/register"
              className="inline-flex h-12 items-center gap-2 rounded-lg bg-signal px-6 text-[15px] font-medium text-white shadow-sm hover:bg-signal-dark"
            >
              Create a free account <ArrowRight className="size-4" />
            </Link>
            {process.env.NEXT_PUBLIC_SHOW_DEMO === "true" && (
              <Link
                href="/login?demo=1"
                className="inline-flex h-12 items-center rounded-lg border border-line-strong bg-card px-6 text-[15px] font-medium text-ink hover:bg-paper"
              >
                Try the demo
              </Link>
            )}
          </div>
        </div>

        <div className="relative mt-16 overflow-hidden rounded-2xl border border-line bg-night p-2 shadow-[var(--shadow-pop)]">
          <div className="grid gap-2 rounded-xl bg-night-2 p-4 sm:grid-cols-3 sm:p-6">
            {[
              { t: "Senior Frontend Engineer", c: "Northwind Labs · Remote", s: "$85K – $110K / year", m: 85, e: true },
              { t: "UI Engineer, Design Systems", c: "Helio Health · London", s: "£65,000 – £80,000 / year", m: 90, est: true },
              { t: "Frontend Developer", c: "Orbit Studio · via X", s: "$45 – $60 / hour", m: 78, e: true },
            ].map((j) => (
              <div key={j.t} className="rounded-xl bg-white/[0.04] p-4 ring-1 ring-white/10">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="text-[14.5px] font-semibold text-white">{j.t}</div>
                    <div className="mt-0.5 text-xs text-white/55">{j.c}</div>
                  </div>
                  <span className="grid size-10 shrink-0 place-items-center rounded-full font-mono text-[13px] font-semibold text-white ring-2 ring-[#2fbf8a]">
                    {j.m}
                  </span>
                </div>
                <div className="mt-4 flex flex-wrap items-center gap-2 text-[12.5px]">
                  <span className="text-[#7ee0b8]">{j.s}</span>
                  {j.est && <span className="rounded bg-[#a86a0c]/30 px-1 text-[10px] font-semibold text-[#ffcf7a]">EST.</span>}
                  {j.e && <span className="text-white/50">· Email apply</span>}
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="border-y border-line bg-card py-20">
        <div className="mx-auto max-w-6xl px-5">
          <h2 className="max-w-2xl font-display text-[42px] leading-tight tracking-tight">
            Everything between &quot;I want this job&quot; and &quot;application sent&quot;.
          </h2>
          <div className="mt-12 grid gap-x-10 gap-y-10 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map((f) => (
              <div key={f.title}>
                <div className="grid size-10 place-items-center rounded-lg bg-signal-soft text-signal">
                  <f.icon className="size-5" />
                </div>
                <h3 className="mt-4 text-[16px] font-semibold">{f.title}</h3>
                <p className="mt-1.5 text-[14.5px] leading-relaxed text-muted-foreground">{f.body}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-5 py-20">
        <div className="grid gap-10 lg:grid-cols-2">
          <div>
            <h2 className="font-display text-[42px] leading-tight tracking-tight">Honest about where jobs come from.</h2>
            <p className="mt-4 text-[15px] leading-relaxed text-muted-foreground">
              Some networks don&apos;t let any app read their posts. Instead of scraping and risking your accounts, Applora uses official
              sources and gives you a one-click import for the rest.
            </p>
          </div>
          <ul className="space-y-3 text-[14.5px]">
            {[
              [Globe2, "Google Jobs and JSearch", "LinkedIn, Indeed, Glassdoor and company career pages"],
              [Search, "X (Twitter)", "Recent “we’re hiring” posts for your roles"],
              [ClipboardPaste, "Facebook, Instagram, WhatsApp", "Paste a post and AI turns it into a job"],
              [ShieldCheck, "Your mailbox", "Send-only access, tokens encrypted at rest"],
            ].map(([Icon, t, d]) => {
              const I = Icon as typeof Globe2;
              return (
                <li key={t as string} className="flex gap-4 rounded-xl border border-line bg-card p-4">
                  <I className="mt-0.5 size-5 shrink-0 text-signal" />
                  <div>
                    <div className="font-medium">{t as string}</div>
                    <div className="text-muted-foreground">{d as string}</div>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      </section>

      <section id="pricing" className="bg-night py-20 text-white">
        <div className="mx-auto max-w-4xl px-5">
          <h2 className="text-center font-display text-[42px] tracking-tight">Simple pricing</h2>
          <div className="mt-10 grid gap-5 sm:grid-cols-2">
            {[
              {
                name: "Free",
                price: 0,
                items: [
                  "2 job roles",
                  "3 CVs",
                  "15 applications a month",
                  "Import posts from any network",
                  "AI research and AI emails with your own API key",
                ],
              },
              {
                name: "Pro",
                price: 19,
                items: [
                  "20 job roles",
                  "25 CVs",
                  "500 applications a month",
                  "AI-written application emails",
                  "40 AI company reports a month",
                  "Auto-apply with daily limits",
                ],
              },
            ].map((p) => (
              <div key={p.name} className={`rounded-2xl p-7 ${p.price ? "bg-white text-ink" : "bg-white/5 ring-1 ring-white/10"}`}>
                <div className="text-sm font-medium opacity-70">{p.name}</div>
                <div className="mt-2 font-display text-[52px] leading-none">
                  ${p.price}
                  <span className="font-sans text-sm opacity-60"> / month</span>
                </div>
                <ul className="mt-6 space-y-2.5 text-sm">
                  {p.items.map((i) => (
                    <li key={i} className="flex gap-2">
                      <Check className="mt-0.5 size-4 shrink-0 text-signal" />
                      {i}
                    </li>
                  ))}
                </ul>
                <Link
                  href="/register"
                  className={`mt-7 flex h-11 items-center justify-center rounded-lg text-sm font-medium ${p.price ? "bg-signal text-white hover:bg-signal-dark" : "bg-white/10 hover:bg-white/15"}`}
                >
                  {p.price ? "Start with Pro" : "Start free"}
                </Link>
              </div>
            ))}
          </div>
        </div>
      </section>

      <footer className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-5 py-8 text-sm text-muted-foreground">
        <Logo />
        <span>© {new Date().getFullYear()} Applora</span>
      </footer>
    </div>
  );
}
