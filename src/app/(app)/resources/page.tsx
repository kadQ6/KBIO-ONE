import { PendingModule } from "@/components/pending-module";
import { requirePage } from "@/lib/auth/guards";

export default async function Page() {
  await requirePage("resources.view");
  return <PendingModule moduleKey="resources" lot={1} />;
}
