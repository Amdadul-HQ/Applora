import Link from "next/link";

export default function NotFound() {
  return (
    <div className="grid min-h-screen place-items-center px-6 text-center">
      <div>
        <p className="font-display text-[72px] leading-none text-signal">404</p>
        <h1 className="mt-3 text-xl font-semibold">This page isn&apos;t here</h1>
        <Link href="/" className="mt-5 inline-block text-sm text-signal-dark hover:underline">
          Back to Applora
        </Link>
      </div>
    </div>
  );
}
