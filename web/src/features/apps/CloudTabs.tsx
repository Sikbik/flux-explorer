/** The two views of the Flux cloud: what the nodes offer, and what runs on them. */
import { Link } from "@tanstack/react-router";
import s from "./apps.module.css";

export function CloudTabs() {
  return (
    <nav className={s.tabs} aria-label="Cloud views">
      <Link to="/cloud" className={s.tab}>
        Capacity
      </Link>
      <Link to="/apps" className={s.tab}>
        Apps
      </Link>
    </nav>
  );
}
