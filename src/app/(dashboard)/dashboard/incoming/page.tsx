import { IncomingWorkScreen } from "@/components/features/incoming/incoming-work-screen";

// الطلبات الواردة — the section's unified incoming table (owner's answer #9,
// option أ). The section's own screens (العينات / الوصفات / طلبات الأشعة) stay
// beside it: they hold sample intake, results and reports, which this table
// does not replace.
export default function Page() {
  return <IncomingWorkScreen mode="section" />;
}
