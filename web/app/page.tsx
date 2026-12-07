import { redirect } from "next/navigation";

// The old "Live overview" page was removed; the home address opens All cameras.
export default function Home() {
  redirect("/cameras");
}
