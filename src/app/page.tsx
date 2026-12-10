import { PrintWorkflow } from "@/components/PrintWorkflow";
import { isAuthEnabled } from "@/server/auth";

// Rendered per request so ACCESS_PASSWORD is read at runtime.
export const dynamic = "force-dynamic";

export default function Home() {
  return <PrintWorkflow showLogout={isAuthEnabled()} />;
}
