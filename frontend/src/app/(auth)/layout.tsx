import { Logo } from "@/components/Logo";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <div className="flex flex-col px-6 py-6 sm:px-12">
        <Logo />
        <div className="flex flex-1 items-center justify-center py-10">
          <div className="w-full max-w-sm">{children}</div>
        </div>
      </div>
      <div className="relative hidden overflow-hidden bg-night lg:block">
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_30%_20%,rgba(242,84,45,0.35),transparent_55%)]" />
        <div className="relative flex h-full flex-col justify-end p-14 text-white">
          <p className="font-display text-[44px] leading-[1.05] tracking-tight">
            &ldquo;I set three roles on Sunday. By Wednesday I had two interviews.&rdquo;
          </p>
          <p className="mt-5 text-sm text-white/60">What we want every Applora user to say.</p>
        </div>
      </div>
    </div>
  );
}
