/**
 * Sets the password of an owner's account, typed by the owner and shown to nobody:
 *
 *   npx tsx scripts/owner-password.ts owner@example.com
 *
 * For a new database, where no one can sign in yet to do it from «المستخدمون».
 * The account must exist and be SUPER_ADMIN. Uses DATABASE_URL from .env.local.
 */
import { config as loadEnv } from "dotenv";

loadEnv({ path: ".env.local", quiet: true });

function ask(question: string): Promise<string> {
  const { stdin, stdout } = process;
  if (!stdin.isTTY) throw new Error("Run this in a terminal: the password is typed by hand.");
  stdout.write(question);
  stdin.setRawMode(true);
  stdin.setEncoding("utf8");
  stdin.resume();
  return new Promise((resolve) => {
    let typed = "";
    const onData = (chunk: string) => {
      for (const c of chunk) {
        if (c === "\u0003") process.exit(130);
        if (c === "\r" || c === "\n") {
          stdin.off("data", onData);
          stdin.setRawMode(false);
          stdin.pause();
          stdout.write("\n");
          return resolve(typed);
        }
        typed = c === "\u007f" ? typed.slice(0, -1) : typed + c;
      }
    };
    stdin.on("data", onData);
  });
}

async function main() {
  const email = process.argv[2]?.trim().toLowerCase();
  if (!email) throw new Error("Usage: npx tsx scripts/owner-password.ts <email>");
  const { prisma } = await import("@/lib/prisma");
  const { hashPassword, passwordSchema } = await import("@/server/services/user-admin");
  try {
    const owner = await prisma.user.findUnique({ where: { email }, select: { id: true, role: true, deletedAt: true } });
    if (!owner || owner.deletedAt || owner.role !== "SUPER_ADMIN") throw new Error("No owner account has this email.");

    const password = await ask("New password (not shown): ");
    const rule = passwordSchema.safeParse(password);
    if (!rule.success) throw new Error(rule.error.issues[0].message);
    if ((await ask("Type it again: ")) !== password) throw new Error("The two passwords differ. Nothing was changed.");

    // Ends any session opened with the old one.
    await prisma.user.update({
      where: { id: owner.id },
      data: { passwordHash: await hashPassword(password), sessionsValidFrom: new Date() },
    });
    await prisma.refreshToken.updateMany({ where: { userId: owner.id, revokedAt: null }, data: { revokedAt: new Date() } });
    console.log(`Done. Sign in at /login with ${email}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
