import { Skeleton } from "@/ui/primitives";
import s from "./shell.module.css";

export function PageLoading() {
  return (
    <div className={s.page} aria-busy="true">
      <Skeleton width={260} height={34} />
      <Skeleton height={180} />
      <Skeleton height={320} />
    </div>
  );
}
