import { Link } from "@tanstack/react-router";
import s from "@/app/shell.module.css";
import { EmptyState } from "@/ui/primitives";

export function NotFound() {
  return (
    <div className={s.page}>
      <h1 className="sr-only">Page not found</h1>
      <EmptyState
        title="There is no page at this address"
        action={<Link to="/">Back to the pulse of the network</Link>}
      >
        Search for a block, transaction, address or node with ⌘K.
      </EmptyState>
    </div>
  );
}
