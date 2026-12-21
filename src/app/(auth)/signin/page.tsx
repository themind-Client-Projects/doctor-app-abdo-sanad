import { phoneSignInEnabled } from "@/lib/phone-signin";
import { SignIn } from "./signin-flow";

/** تسجيل دخول المريض. */
export default function SignInPage() {
  return <SignIn phoneSignIn={phoneSignInEnabled()} />;
}
