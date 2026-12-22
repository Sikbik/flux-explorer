/** Runs the block checks in the browser and says plainly what they prove. */
import { Check, Minus, ShieldCheck, X } from "lucide-react";
import { useMemo } from "react";
import { useRegistry } from "@/app/queries";
import { verifyBlock } from "@/chain/verify";
import type { Block } from "@/data/contract";
import { Badge, Panel } from "@/ui/primitives";
import s from "./block.module.css";

export function VerifyPanel({ block, simulated }: { block: Block; simulated: boolean }) {
  const registry = useRegistry();
  // Sources without an index do not give the producer's key; the registry has the key in use now.
  const registered = registry.data?.nodes.find((n) => n.collateral === block.producer?.collateral)?.pubkey ?? null;
  const checks = useMemo(
    () =>
      verifyBlock({
        hash: block.hash,
        header: block.header,
        merkleRoot: block.merkleRoot,
        txids: block.txs.map((t) => t.txid),
        producerCollateral: block.producer?.collateral ?? null,
        producerPubKey: block.producerPubKey ?? registered,
        keyIsCurrentOnly: !block.producerPubKey,
      }),
    [block, registered],
  );
  const failed = checks.some((c) => c.passed === false);
  const passed = checks.filter((c) => c.passed === true).length;

  return (
    <Panel
      title="Checked in your browser"
      subtitle="Recomputed here from the block's own bytes, so you need not take this page's word for it"
      actions={
        simulated ? (
          <Badge tone="warn">Simulated block</Badge>
        ) : failed ? (
          <Badge tone="crit" icon={<X />}>
            Does not match
          </Badge>
        ) : passed === checks.length ? (
          <Badge tone="ok" icon={<ShieldCheck />}>
            All checks pass
          </Badge>
        ) : (
          <Badge tone="neutral">{passed} checked</Badge>
        )
      }
    >
      <ol className={s.checks}>
        {checks.map((check, i) => (
          <li key={check.id} className="rise" style={{ ["--i" as string]: i * 3 }}>
            <span
              className={check.passed === true ? s.checkOk : check.passed === false ? s.checkBad : s.checkSkip}
              aria-hidden="true"
            >
              {check.passed === true ? (
                <Check size={14} />
              ) : check.passed === false ? (
                <X size={14} />
              ) : (
                <Minus size={14} />
              )}
            </span>
            <span>
              <span className={s.checkLabel}>
                {check.label}
                <span className="sr-only">
                  {check.passed === true ? ": passed" : check.passed === false ? ": failed" : ": not checked"}
                </span>
              </span>
              <span className={s.checkDetail}>{check.detail}</span>
            </span>
          </li>
        ))}
      </ol>
      <p className={s.fineprint}>
        This proves the block is internally consistent and signed by the node it names. Whether that node was due to
        produce it, and whether every transaction is valid, is checked by the node serving the data.
      </p>
    </Panel>
  );
}
