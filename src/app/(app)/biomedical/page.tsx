import { PendingModule } from "@/components/pending-module";
import { requirePage } from "@/lib/auth/guards";

export default async function Page() {
  await requirePage("biomedical.view");
  return <PendingModule moduleKey="biomedical" lot={4} />;
}
