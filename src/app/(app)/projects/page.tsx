import { PendingModule } from "@/components/pending-module";
import { requirePage } from "@/lib/auth/guards";

export default async function Page() {
  await requirePage("projects.view");
  return <PendingModule moduleKey="projects" lot={1} />;
}
