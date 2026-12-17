import { IncomingWorkScreen } from "@/components/features/incoming/incoming-work-screen";

// العمل الوارد للأقسام — every section's incoming table, for the one person
// answer #11 lets undo a step after five minutes: «وبعدها لا يملك التراجع إلا
// الأدمن».
export default function Page() {
  return <IncomingWorkScreen mode="admin" />;
}
