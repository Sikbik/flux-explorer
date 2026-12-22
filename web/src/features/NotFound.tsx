import { Link } from "@tanstack/react-router";
import s from "@/app/shell.module.css";
import { SEARCH_SHORTCUT } from "@/lib/platform";
import { EmptyState } from "@/ui/primitives";

export function NotFound() {
  return (
    <div className={s.page}>
      <h1 className="sr-only">Page not found</h1>
      <EmptyState
        title="There is no page at this address"
        action={<Link to="/">Back to the pulse of the network</Link>}
      >
        Search for a block, transaction, address, node or app with {SEARCH_SHORTCUT}.
      </EmptyState>
    </div>
  );
}
