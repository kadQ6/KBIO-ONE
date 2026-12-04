import { PendingModule } from "@/components/pending-module";
import { requirePage } from "@/lib/auth/guards";

export default async function Page() {
  await requirePage("inbox.use");
  return <PendingModule moduleKey="inbox" lot={5} />;
}
