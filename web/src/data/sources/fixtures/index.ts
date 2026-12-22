/** The recorded answers with types; see README.md. */
import type { Hash, Height } from "@/data/contract";
import type { ChainInfo, NodeCount, NodeRow, WinnerRow } from "../public/fluxos";
import type { InsightAddress, InsightInterval, InsightRichRow, InsightTx, InsightUtxo } from "../public/insight";
import answersJson from "./answers.json";
import blocksJson from "./blocks.json";
import nodesJson from "./nodes.json";
import transactionsJson from "./transactions.json";

interface Envelope<T> {
  status: string;
  data: T;
}

interface DaySum {
  date: string;
  sum: string;
}

/** raw blocks by height, hex */
export const blocks: Record<Height, string> = blocksJson;

export const nodes = nodesJson as {
  before: { height: Height; rows: NodeRow[] };
  blocks: Record<Height, string>;
  after: { height: Height; rows: NodeRow[] };
};

export const transactions = transactionsJson as Record<
  "coinbase" | "confirm" | "app" | "unshield" | "unsprout",
  InsightTx & { blockhash: Hash; blockheight: Height }
>;

export const answers = answersJson as {
  chain: Envelope<ChainInfo>;
  count: Envelope<NodeCount>;
  winners: Envelope<Record<string, WinnerRow>>;
  missingTx: Envelope<unknown>;
  missingHeight: Envelope<unknown>;
  info: { info: { version: number } };
  address: InsightAddress;
  utxos: InsightUtxo[];
  rich: InsightRichRow[];
  intervals: InsightInterval[];
  transactions: { date: string; transaction_count: number; block_count: number }[];
  supply: DaySum[];
  outputs: DaySum[];
  socket: string[];
};
