import Link from "next/link";

export function LogoMark({ className = "size-7" }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden>
      <rect width="32" height="32" rx="9" fill="#f2542d" />
      <path d="M8 18.5 24 9l-5.2 15.2-3.4-5.3L8 18.5Z" fill="#fff" />
      <path d="m15.4 18.9 3.4 5.3 1-3-4.4-2.3Z" fill="#ffd2c4" />
    </svg>
  );
}

export function Logo({ href = "/", dark = false }: { href?: string; dark?: boolean }) {
  return (
    <Link href={href} className="flex items-center gap-2.5">
      <LogoMark />
      <span className={`text-[17px] font-semibold tracking-tight ${dark ? "text-white" : "text-ink"}`}>Applora</span>
    </Link>
  );
}
