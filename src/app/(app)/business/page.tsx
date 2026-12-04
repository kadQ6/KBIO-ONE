import { PendingModule } from "@/components/pending-module";
import { requirePage } from "@/lib/auth/guards";

export default async function Page() {
  await requirePage("business.view");
  return <PendingModule moduleKey="business" lot={2} />;
}
