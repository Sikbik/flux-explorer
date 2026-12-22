import type { ReactNode } from "react";
import s from "./page-header.module.css";

/** The title block at the top of a page. */
export function PageHeader({
  title,
  kicker,
  children,
  aside,
}: {
  title: ReactNode;
  /** a short line above the title, e.g. badges */
  kicker?: ReactNode;
  /** a line of context under the title */
  children?: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <header className={s.header}>
      <div className={s.main}>
        {kicker && <div className={s.kicker}>{kicker}</div>}
        <h1 className={s.title}>{title}</h1>
        {children && <div className={s.sub}>{children}</div>}
      </div>
      {aside && <div className={s.aside}>{aside}</div>}
    </header>
  );
}
