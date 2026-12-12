import type { Metadata } from "next";
import LiveAnalysis from "@/components/LiveAnalysis";

export const metadata: Metadata = { title: "Live analysis" };

export default function Page() {
  return <LiveAnalysis />;
}
