/** Full-screen message with its buttons (error and not-found pages). */
export function MessageScreen({ title, text, children }: { title: string; text: string; children: React.ReactNode }) {
  return (
    <main className="min-h-dvh max-w-md mx-auto px-6 pt-safe pb-safe flex flex-col justify-center">
      <h1 className="text-2xl font-bold">{title}</h1>
      <p className="mt-2 text-muted">{text}</p>
      <div className="mt-6 space-y-3">{children}</div>
    </main>
  );
}
