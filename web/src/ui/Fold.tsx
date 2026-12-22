/** A section that can be put away to a single line. The choice is remembered, for every address alike. */
import { type ReactNode, useMemo } from "react";
import { useSettings } from "@/lib/settings";
import { cx, FoldContext } from "./primitives";
import s from "./ui.module.css";

export function Fold({
  id,
  title,
  summary,
  float,
  children,
}: {
  id: string;
  title: string;
  /** what a put away section still says */
  summary?: ReactNode;
  /** the section has no panel heading of its own to offer hiding: float the button over it */
  float?: boolean;
  children: ReactNode;
}) {
  const folded = useSettings((state) => state.folded[id] ?? false);
  const setFolded = useSettings((state) => state.setFolded);
  const control = useMemo(() => ({ title, fold: () => setFolded(id, true) }), [title, id, setFolded]);

  if (folded) {
    return (
      <section className={s.folded} aria-label={title}>
        <h2 className={s.panelTitle}>{title}</h2>
        {summary && <span className={s.foldSummary}>{summary}</span>}
        <span className={s.panelRule} aria-hidden="true" />
        <button
          type="button"
          className={cx(s.button, s.small, s.fold)}
          aria-label={`Show ${title}`}
          onClick={() => setFolded(id, false)}
        >
          Show
        </button>
      </section>
    );
  }
  if (!float) return <FoldContext.Provider value={control}>{children}</FoldContext.Provider>;
  return (
    <div className={s.floatHost}>
      {children}
      <button
        type="button"
        className={cx(s.button, s.small, s.fold, s.floating)}
        aria-label={`Hide ${title}`}
        onClick={control.fold}
      >
        Hide
      </button>
    </div>
  );
}
