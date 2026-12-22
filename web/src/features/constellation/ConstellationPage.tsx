/** The constellation: a live map of who sends FLUX to whom, starting from one address. */
import { useParams } from "@tanstack/react-router";
import { CircleDashed } from "lucide-react";
import shell from "@/app/shell.module.css";
import { transparentKind } from "@/chain/address";
import { EmptyState } from "@/ui/primitives";
import { MapPage } from "./MapPage";
import { StartPage } from "./StartPage";

export function ConstellationPage() {
  // Mounted on "/constellation" and on "/constellation/$address".
  const { address } = useParams({ strict: false });
  if (!address) return <StartPage />;
  if (!transparentKind(address)) {
    return (
      <div className={shell.page}>
        <EmptyState title="That is not a Flux address" icon={<CircleDashed size={44} strokeWidth={1.25} />}>
          A map can start from any transparent address. They begin with t1 or t3 and carry a checksum.
        </EmptyState>
      </div>
    );
  }
  return <MapPage address={address} />;
}
