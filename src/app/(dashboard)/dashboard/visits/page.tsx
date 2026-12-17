import { FieldWorkScreen } from "@/components/features/orders/field-work-screen";

// The owner's answers #33–#38 — see FieldWorkScreen. The nurse's زياراتي and the
// driver's رحلاتي are one screen with two titles.
export default function Page() {
  return <FieldWorkScreen kind="visits" />;
}
