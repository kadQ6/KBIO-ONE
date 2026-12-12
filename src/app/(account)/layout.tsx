import Link from "next/link";
import { BrandLogo } from "@/components/brand/brand-logo";

/** Pages de compte hors de l'application : accessibles même quand la double authentification reste à activer. */
export default function AccountLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="min-h-dvh bg-bg p-4">
      <div className="mx-auto max-w-2xl space-y-4">
        <div className="flex items-center justify-between"><BrandLogo size="sm" /><Link href="/today" className="text-sm text-accent hover:underline">K’BIO ONE</Link></div>
        {children}
      </div>
    </main>
  );
}
