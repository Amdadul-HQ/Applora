"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { useSWRConfig } from "swr";
import { Button, Field, Input } from "@/components/kit";
import { Button as ShadButton } from "@/components/ui/button";
import { api, errorMessage } from "@/lib/api";

/** The demo login is shown only where the demo account exists: local development started with scripts/start.sh. */
const SHOW_DEMO = process.env.NEXT_PUBLIC_SHOW_DEMO === "true";

export function AuthForm({ mode }: { mode: "login" | "register" }) {
  const router = useRouter();
  const params = useSearchParams();
  const { mutate } = useSWRConfig();
  const [form, setForm] = useState({ name: "", email: "", password: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (SHOW_DEMO && params.get("demo")) setForm((f) => ({ ...f, email: "demo@applora.local", password: "Demo12345" }));
  }, [params]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/auth/${mode}`, { body: mode === "login" ? { email: form.email, password: form.password } : form });
      await mutate(() => true, undefined, { revalidate: false });
      const next = params.get("next");
      router.replace(safeNext(next));
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      <div>
        <h1 className="font-display text-[38px] leading-none tracking-tight">
          {mode === "login" ? "Welcome back" : "Create your account"}
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {mode === "login" ? "Log in to see your matches." : "Free forever for up to two roles. No card needed."}
        </p>
      </div>
      {mode === "register" && (
        <Field label="Full name" hint="Used to sign your application emails.">
          {(id) => (
            <Input id={id} required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoComplete="name" />
          )}
        </Field>
      )}
      <Field label="Email">
        {(id) => (
          <Input
            id={id}
            type="email"
            required
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
            autoComplete="email"
          />
        )}
      </Field>
      <Field
        label="Password"
        hint={
          mode === "register" ? (
            "At least 8 characters, and not a common password."
          ) : (
            <Link href="/forgot-password" className="text-signal-dark hover:underline">
              Forgot your password?
            </Link>
          )
        }
      >
        {(id) => (
          <Input
            id={id}
            type="password"
            required
            minLength={mode === "register" ? 8 : 1}
            value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
            autoComplete={mode === "login" ? "current-password" : "new-password"}
          />
        )}
      </Field>
      {error && (
        <p role="alert" className="rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">
          {error}
        </p>
      )}
      <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy}>
        {mode === "login" ? "Log in" : "Create account"}
      </Button>
      {mode === "login" && SHOW_DEMO && (
        <ShadButton
          type="button"
          variant="link"
          onClick={() => setForm({ name: "", email: "demo@applora.local", password: "Demo12345" })}
          className="w-full text-muted-foreground hover:text-ink"
        >
          Fill in the demo account
        </ShadButton>
      )}
      <p className="text-center text-sm text-muted-foreground">
        {mode === "login" ? (
          <>
            New here?{" "}
            <Link href="/register" className="font-medium text-signal-dark hover:underline">
              Create an account
            </Link>
          </>
        ) : (
          <>
            Already have an account?{" "}
            <Link href="/login" className="font-medium text-signal-dark hover:underline">
              Log in
            </Link>
          </>
        )}
      </p>
    </form>
  );
}

/** Only same-site paths. "//host" and "/\\host" are read by browsers as another site. */
function safeNext(next: string | null) {
  return next && next.startsWith("/") && !next.startsWith("//") && !next.includes("\\") ? next : "/dashboard";
}
