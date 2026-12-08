"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { Button, Field, Input } from "@/components/kit";
import { api, errorMessage } from "@/lib/api";

function ResetInner() {
  const token = useSearchParams().get("token") ?? "";
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/auth/reset", { body: { token, password } });
      router.replace("/dashboard");
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  if (!token)
    return (
      <p className="text-sm text-muted-foreground">
        This link is missing its token.{" "}
        <Link href="/forgot-password" className="text-signal-dark hover:underline">
          Ask for a new one
        </Link>
        .
      </p>
    );

  return (
    <form onSubmit={submit} className="space-y-5">
      <h1 className="font-display text-[38px] leading-none tracking-tight">Choose a new password</h1>
      <Field label="New password" hint="At least 8 characters, and not a common password. Other devices will be signed out.">
        {(id) => (
          <Input
            id={id}
            type="password"
            required
            minLength={8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
          />
        )}
      </Field>
      {error && <p className="rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">{error}</p>}
      <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy}>
        Save password
      </Button>
    </form>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense>
      <ResetInner />
    </Suspense>
  );
}
