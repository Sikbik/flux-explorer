/** The recorded answers with types; see README.md. */
import type { Hash, Height } from "@/data/contract";
import type { ChainInfo, NodeCount, NodeRow } from "../public/fluxos";
import type { InsightAddress, InsightInterval, InsightRichRow, InsightTx, InsightUtxo } from "../public/insight";
import answersJson from "./answers.json";
import blocksJson from "./blocks.json";
import nodesJson from "./nodes.json";
import rattleJson from "./rattle.json";
import transactionsJson from "./transactions.json";

interface Envelope<T> {
  status: string;
  data: T;
}

type AddressSums = InsightAddress & { balanceSat: number; totalReceivedSat: number };

interface AddressHistory {
  totalItems: number;
  items: InsightTx[];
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

/** What a fluxd-rattle node answered to some paths of its API. */
export const rattle: Record<keyof typeof rattleJson, { path: string; answer: object }> = rattleJson;

export const answers = answersJson as {
  chain: Envelope<ChainInfo>;
  count: Envelope<NodeCount>;
  missingTx: Envelope<unknown>;
  missingHeight: Envelope<unknown>;
  info: { info: { version: number } };
  /** one address: its sums, the start of its history and of its unspent outputs, asked for at once */
  address: AddressSums;
  history: AddressHistory;
  utxos: InsightUtxo[];
  /** another address, whose newest transaction waits for a block, and what the gateway knows of that one */
  waiting: { address: AddressSums; history: AddressHistory; pool: Envelope<Record<Hash, { time: number }>> };
  rich: InsightRichRow[];
  intervals: InsightInterval[];
  transactions: { date: string; transaction_count: number; block_count: number }[];
  supply: DaySum[];
  outputs: DaySum[];
  socket: string[];
};
