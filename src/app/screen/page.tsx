import type { Metadata } from "next";
import { Projector } from "@/components/Projector";

export const metadata: Metadata = { title: "Now Playing · Hackathon Jukebox" };

export default function ScreenPage() {
  return <Projector />;
}
