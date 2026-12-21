import { prisma } from "@/lib/prisma";

/** Keys the code reads. One nothing reads would be a setting that does nothing. */
export const SUPPORT_WHATSAPP = "support.whatsapp";

export async function readSetting(key: string): Promise<string | null> {
  const row = await prisma.appSetting.findUnique({ where: { key }, select: { value: true } });
  return row?.value || null;
}

/** An empty value removes the row: the app then hides what depended on it. */
export async function writeSetting(key: string, value: string | null) {
  if (!value) {
    await prisma.appSetting.deleteMany({ where: { key } });
    return null;
  }
  await prisma.appSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
  return value;
}
