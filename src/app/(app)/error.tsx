"use client";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Alert } from "@/components/ui/feedback";

export default function AppError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useTranslations("errors");
  return (
    <div className="mx-auto max-w-lg space-y-4 py-10">
      <Alert tone="danger">{t("generic")}</Alert>
      <Button variant="outline" onClick={reset}>{t("retry")}</Button>
    </div>
  );
}
