import Link from "next/link";
import Icon from "@/components/ui/Icon";
import { buttonClass } from "@/components/ui/Button";

export default function NotFound() {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center text-center">
      <span className="grid h-12 w-12 place-items-center rounded-2xl border border-line bg-panel text-faint shadow-sm">
        <Icon name="scan" size={22} />
      </span>
      <p className="mt-4 text-sm font-medium text-accent">404</p>
      <h1 className="mt-1 text-2xl font-semibold tracking-tight">Page not found</h1>
      <p className="mt-2 max-w-sm text-sm text-muted">This page does not exist. Head back to the live overview.</p>
      <Link href="/" className={buttonClass("primary", "md", "mt-6")}>
        <Icon name="activity" size={16} />Go to Live overview
      </Link>
    </div>
  );
}
