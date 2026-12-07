import { redirect } from "next/navigation";

// The AI reports dashboard is now the home page.
export default function Reports() {
  redirect("/");
}
