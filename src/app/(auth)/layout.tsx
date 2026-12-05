import { BrandLogo } from "@/components/brand/brand-logo";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-bg p-4">
      <div className="w-full max-w-sm overflow-hidden rounded-xl border border-border bg-surface shadow-sm">
        <div className="flex justify-center bg-brand-bg px-6 py-8">
          <BrandLogo size="lg" />
        </div>
        <div className="p-6">{children}</div>
      </div>
    </main>
  );
}
