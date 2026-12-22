/**
 * The fallback while a staff, sign-in or printed page resolves.
 *
 * Not at the root, and not over the public pages: those are built ahead of time
 * and need no waiting room, and a `loading.tsx` above one sends its content in a
 * hidden block behind the placeholder — what a search engine reads first.
 */
export default function AppLoading() {
  return (
    <main
      dir="rtl"
      className="flex min-h-screen items-center justify-center bg-background"
    >
      <div className="flex flex-col items-center gap-3">
        <div className="flex h-12 w-12 animate-pulse items-center justify-center rounded-xl bg-primary text-2xl font-bold text-primary-foreground">
          و
        </div>
        <p className="text-sm text-muted-foreground">جاري التحميل...</p>
      </div>
    </main>
  );
}
