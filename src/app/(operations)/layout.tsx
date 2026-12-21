import { SessionProvider } from "next-auth/react";
import { OpsShell } from "@/components/operations/ops-shell";

export default function OperationsLayout({ children }: { children: React.ReactNode }) {
  return (
    <SessionProvider>
      <OpsShell>{children}</OpsShell>
    </SessionProvider>
  );
}
