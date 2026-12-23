/** What the cloud's pages say in the simulation, whose network has nodes but no apps on them. */
import { CloudOff } from "lucide-react";
import shell from "@/app/shell.module.css";
import { switchSource } from "@/app/source";
import { PageHeader } from "@/ui/PageHeader";
import { Button, EmptyState } from "@/ui/primitives";
import { CloudTabs } from "./CloudTabs";

export function NoSimulatedApps({ title }: { title: string }) {
  return (
    <div className={shell.page}>
      <PageHeader title={title} aside={<CloudTabs />} />
      <EmptyState
        icon={<CloudOff size={44} strokeWidth={1.25} />}
        title="The simulated network has no apps"
        action={
          <Button small onClick={() => switchSource("public")}>
            Use the public Flux APIs
          </Button>
        }
      >
        What runs on Flux, and on which hardware, is only known of the real network.
      </EmptyState>
    </div>
  );
}
