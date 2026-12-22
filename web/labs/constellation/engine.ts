/** The engine without any interface. Drive it from the console: `lab.session`, `lab.stage`. */
import "@/design/fonts";
import "@/design/base.css";
import { APP_PAYMENT_ADDRESSES, DEV_FUND_ADDRESS } from "@/chain/protocol";
import { fleetsOf } from "@/constellation/look";
import { Session } from "@/constellation/session";
import { Stage } from "@/constellation/stage";
import { createSource, network } from "./source";

const params = new URLSearchParams(location.search);
const names: Record<string, string> = {
  dev: DEV_FUND_ADDRESS,
  apps: APP_PAYMENT_ADDRESSES.at(-1)!.address,
  exchange: network.exchange,
  operator: network.operator,
  trader: network.trader,
};
const focus = names[params.get("focus") ?? "trader"]!;

const session = new Session({
  source: createSource("demo"),
  focus,
  axis: innerWidth >= innerHeight ? "x" : "y",
  fleets: fleetsOf(network.nodes),
});
const stage = new Stage(document.getElementById("stage")!, {
  still: params.has("still"),
  onSelect: (selection) => session.select(selection),
  onOpen: (id) => void session.open(id),
});
const sync = () => stage.show(session.getSnapshot());
session.subscribe(sync);
sync();
void session.open(focus);
Object.assign(window, { lab: { session, stage, names, network } });
