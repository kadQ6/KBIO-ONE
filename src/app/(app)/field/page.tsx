import { PendingModule } from "@/components/pending-module";
import { requirePage } from "@/lib/auth/guards";

export default async function Page() {
  await requirePage("field.use");
  return <PendingModule moduleKey="field" lot={4} />;
}
