/**
 * Is signing in by phone offered?
 *
 * Off until the WhatsApp sender is finished — the owner's word of 2026-12-21:
 * Google only for now. Showing the field meanwhile asks people to wait for a
 * code that never comes. To bring it back: set PHONE_SIGNIN_ENABLED=1 and
 * redeploy; nothing else changes. Server-side only.
 */
export function phoneSignInEnabled(): boolean {
  return process.env.PHONE_SIGNIN_ENABLED === "1";
}
