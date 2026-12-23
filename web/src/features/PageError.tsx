/** Shown in place of a page that failed to draw; the header and navigation stay usable. */
import { type ErrorComponentProps, Link, useRouter } from "@tanstack/react-router";
import { TriangleAlert } from "lucide-react";
import s from "@/app/shell.module.css";
import { Button, EmptyState } from "@/ui/primitives";

export function PageError({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  const retry = () => {
    reset();
    void router.invalidate();
  };
  return (
    <div className={s.page} role="alert">
      <EmptyState
        heading
        title="This page failed to draw"
        icon={<TriangleAlert size={44} strokeWidth={1.25} />}
        action={
          <>
            <Button small onClick={retry}>
              Try again
            </Button>
            <Link to="/">Back to the pulse of the network</Link>
          </>
        }
      >
        {error instanceof Error ? error.message : String(error)}
      </EmptyState>
    </div>
  );
}
