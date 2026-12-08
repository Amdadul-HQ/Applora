"use client";

import Link from "next/link";
import { useState } from "react";
import { Button, Field, Input } from "@/components/kit";
import { api, errorMessage } from "@/lib/api";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/auth/forgot", { body: { email } });
      setSent(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return sent ? (
    <div className="space-y-4">
      <h1 className="font-display text-[38px] leading-none tracking-tight">Check your email</h1>
      <p className="text-sm text-muted-foreground">
        If an account exists for {email}, we sent a link to reset the password. It expires in one hour.
      </p>
      <Link href="/login" className="inline-block text-sm font-medium text-signal-dark hover:underline">
        Back to log in
      </Link>
    </div>
  ) : (
    <form onSubmit={submit} className="space-y-5">
      <div>
        <h1 className="font-display text-[38px] leading-none tracking-tight">Reset your password</h1>
        <p className="mt-2 text-sm text-muted-foreground">Enter your account email and we&apos;ll send you a reset link.</p>
      </div>
      <Field label="Email">
        {(id) => <Input id={id} type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />}
      </Field>
      {error && <p className="rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">{error}</p>}
      <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy}>
        Send reset link
      </Button>
      <p className="text-center text-sm text-muted-foreground">
        <Link href="/login" className="font-medium text-signal-dark hover:underline">
          Back to log in
        </Link>
      </p>
    </form>
  );
}
