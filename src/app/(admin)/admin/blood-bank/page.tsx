import { BloodBankScreen } from "@/components/features/blood-bank/blood-bank-screen";

/**
 * The same screen the call centre uses. The owner's page was a copy that had
 * fallen behind it: it offered donors of every blood group, which the server
 * refuses.
 */
export default function Page() {
  return <BloodBankScreen />;
}
