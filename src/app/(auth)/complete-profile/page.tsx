import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { needsOnboarding } from "@/lib/patient-onboarding";
import { phoneSignInEnabled } from "@/lib/phone-signin";
import { resolveHomePath } from "@/lib/roles";
import { CompleteProfileForm } from "./complete-profile-form";

/**
 * إكمال الملف الشخصي — the details sign-in cannot supply.
 *
 * Both paths land here, because each is missing something different: phone OTP
 * gives a number but no name or city; Google gives a name and email but no
 * phone. One screen, one completeness rule.
 *
 * Every sign-in passes through, so the decision is made HERE, on the server,
 * before anything is drawn. It used to be made in the browser once the account
 * had loaded: someone we already knew saw «أكمل بياناتك» empty, watched their
 * own name and number fill themselves in, and was then moved on — as though
 * the app had forgotten them.
 */
export default async function CompleteProfilePage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const { next: raw } = await searchParams;
  const session = await auth();
  if (!session?.user?.id) redirect("/signin");

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { name: true, phone: true, governorateId: true, area: true, role: true },
  });
  if (!user) redirect("/signin");

  // Resolved against the REAL role, known only now — and guarded, since
  // `?next=https://evil.com` would otherwise make this an open redirect.
  const next = resolveHomePath(user.role, typeof raw === "string" ? raw : null);
  if (!needsOnboarding(user)) redirect(next);

  const governorates = await prisma.governorate.findMany({
    where: { isActive: true },
    orderBy: { name: "asc" },
    select: { id: true, name: true, areas: true },
  });

  return (
    <CompleteProfileForm
      user={{ name: user.name, phone: user.phone, governorateId: user.governorateId, area: user.area }}
      governorates={governorates.map((g) => ({
        id: g.id,
        name: g.name,
        areas: Array.isArray(g.areas) ? g.areas.filter((a): a is string => typeof a === "string") : [],
      }))}
      next={next}
      phoneSignIn={phoneSignInEnabled()}
    />
  );
}
