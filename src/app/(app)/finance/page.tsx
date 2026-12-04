import { PendingModule } from "@/components/pending-module";
import { requirePage } from "@/lib/auth/guards";

export default async function Page() {
  await requirePage("finance.view");
  return <PendingModule moduleKey="finance" lot={3} />;
}
