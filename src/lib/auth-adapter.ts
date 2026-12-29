import type { Adapter } from "next-auth/adapters";
import { PrismaAdapter } from "@auth/prisma-adapter";
import { prisma } from "./prisma";
import { dropDeletedLink } from "@/server/services/google-identity";

const base = PrismaAdapter(prisma);

/**
 * The web sign-in's view of accounts. NextAuth asks who a Google identity
 * belongs to before anything else, so this is where a link left on a deleted
 * account is dropped; it then registers the person as new.
 */
export const authAdapter: Adapter = {
  ...base,
  async getUserByAccount(account) {
    if (account.provider === "google") await dropDeletedLink(account.providerAccountId);
    return base.getUserByAccount!(account);
  },
};
