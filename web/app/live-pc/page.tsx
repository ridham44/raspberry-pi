import type { Metadata } from "next";
import LiveHost from "@/components/LiveHost";

export const metadata: Metadata = { title: "Live PC" };

export default function Page() {
  return <LiveHost host="pc" />;
}
