import { Suspense } from "react";
import { AttendeeApp } from "@/components/AttendeeApp";
import { Landing } from "@/components/Landing";
import { getCurrentUser } from "@/lib/session";

export default function Page({ searchParams }: PageProps<"/">) {
  return (
    <Suspense fallback={<Splash />}>
      <Home searchParams={searchParams} />
    </Suspense>
  );
}

async function Home({ searchParams }: { searchParams: PageProps<"/">["searchParams"] }) {
  const user = await getCurrentUser();
  if (!user) {
    const { error } = await searchParams;
    return <Landing error={typeof error === "string" ? error : undefined} />;
  }
  return <AttendeeApp user={user} />;
}

function Splash() {
  return <div className="flex min-h-dvh items-center justify-center text-4xl" aria-label="Loading">📻</div>;
}
