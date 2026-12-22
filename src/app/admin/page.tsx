import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { AdminConsole } from "@/components/AdminConsole";
import { getCurrentUser } from "@/lib/session";

export const metadata: Metadata = { title: "Admin · Hackathon Jukebox" };

export default function AdminPage({ searchParams }: PageProps<"/admin">) {
  return (
    <Suspense fallback={<p className="p-8 text-zinc-500">Loading admin console…</p>}>
      <Admin searchParams={searchParams} />
    </Suspense>
  );
}

async function Admin({ searchParams }: { searchParams: PageProps<"/admin">["searchParams"] }) {
  const user = await getCurrentUser();
  if (!user || user.role !== "admin") redirect("/");
  const { spotify } = await searchParams;
  return <AdminConsole user={user} spotifyNotice={typeof spotify === "string" ? spotify : undefined} />;
}
