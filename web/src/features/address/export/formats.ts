/**
 * CSV files in the layouts that tax software reads. The columns are those of each tool's own template:
 * Koinly's universal template, CoinTracker's CSV template, CoinLedger's universal manual import and Summ's
 * (Crypto Tax Calculator) custom CSV.
 *
 * Koinly, CoinTracker and CoinLedger get the network fee inside the amount sent, which keeps their balances
 * right however they treat a separate fee. Summ has its fee columns, as its examples do.
 *
 * No template gets a column of our own, so where one has none for the price of one FLUX, the price goes in the
 * row's description.
 */
import { addressLabel } from "@/lib/labels";
import type { Entry, EntryType } from "./entries";

export type FormatId = "koinly" | "cointracker" | "coinledger" | "summ" | "sheet";

export interface Format {
  id: FormatId;
  label: string;
  /** what the file looks like, in a line */
  about: string;
  header: readonly string[];
  row(entry: Entry): string[];
}

const COIN = "FLUX";

/** An amount in whole FLUX, exactly, without separators. */
export function flux(zat: bigint): string {
  const whole = zat / 100_000_000n;
  const rest = zat % 100_000_000n;
  return rest === 0n ? `${whole}` : `${whole}.${rest.toString().padStart(8, "0").replace(/0+$/, "")}`;
}

/** US dollars in cents, or with every digit for an amount under one cent. */
const money = (value: number): string => (value >= 0.01 ? value.toFixed(2) : value.toFixed(8).replace(/\.?0+$/, ""));
/** The price of one FLUX, for a column of its own. */
const rate = (price: number): string => price.toFixed(6);

/** "2026-03-04 05:06:07" in UTC. */
const iso = (unix: number): string => new Date(unix * 1000).toISOString().replace("T", " ").slice(0, 19);
/** "03/04/2026 05:06:07" in UTC. */
const american = (unix: number): string => {
  const text = iso(unix);
  return `${text.slice(5, 7)}/${text.slice(8, 10)}/${text.slice(0, 4)} ${text.slice(11)}`;
};

const incoming = (e: Entry) => e.type === "reward" || e.type === "received";

function otherSide(e: Entry): string {
  const first = e.counterparties[0];
  if (!first) return e.shielded ? "a shielded address" : "an address the chain does not name";
  const label = addressLabel(first);
  const name = label ? `${label} (${first})` : first;
  return e.counterparties.length > 1 ? `${name} and others` : name;
}

export function describe(e: Entry): string {
  switch (e.type) {
    case "reward":
      return e.count > 1 ? `${e.count} block rewards on ${iso(e.time).slice(0, 10)}` : "Block reward";
    case "received":
      return `From ${otherSide(e)}`;
    case "app":
      return "Flux app payment";
    case "sent":
      return `To ${otherSide(e)}`;
    case "fee":
      return "Network fee for sending to itself";
  }
}

/** The same, saying how much of what was sent is the fee, for layouts that fold it in. */
const describeWithFee = (e: Entry): string =>
  e.fee > 0n && e.type !== "fee" ? `${describe(e)}, with a network fee of ${flux(e.fee)} ${COIN}` : describe(e);

/** And what one FLUX cost at the time, for layouts with no column for that. */
function describeWithPrice(e: Entry): string {
  if (e.price === null) return describeWithFee(e);
  const average = e.count > 1 ? " on average" : "";
  return `${describeWithFee(e)} (${COIN} at $${e.price.toFixed(4)}${average})`;
}

/** [amount, currency] for one side of a row, or two empty cells. */
const side = (zat: bigint | null): [string, string] => (zat === null ? ["", ""] : [flux(zat), COIN]);
const received = (e: Entry) => side(incoming(e) ? e.amount : null);
const sent = (e: Entry) => side(incoming(e) ? null : e.amount + e.fee);

const COINLEDGER: Record<EntryType, string> = {
  reward: "Staking",
  received: "Deposit",
  sent: "Withdrawal",
  app: "Merchant Payment",
  fee: "Fee",
};

const SUMM: Record<EntryType, string> = {
  reward: "staking",
  received: "receive",
  sent: "send",
  app: "expense",
  fee: "fee",
};

const SHEET: Record<EntryType, string> = {
  reward: "Block reward",
  received: "Received",
  sent: "Sent",
  app: "App payment",
  fee: "Network fee",
};

export const FORMATS: readonly Format[] = [
  {
    id: "koinly",
    label: "Koinly",
    about:
      "Koinly's own columns: Sent and Received apart, and Net Worth for the row's total in US dollars. " +
      "The price of one FLUX is in each description.",
    header: [
      "Date",
      "Sent Amount",
      "Sent Currency",
      "Received Amount",
      "Received Currency",
      "Fee Amount",
      "Fee Currency",
      "Net Worth Amount",
      "Net Worth Currency",
      "Tag",
      "Description",
      "TxHash",
    ],
    row: (e) => [
      iso(e.time),
      ...sent(e),
      ...received(e),
      "",
      "",
      ...(e.value === null ? ["", ""] : [money(e.value), "USD"]),
      e.type === "reward" ? "reward" : e.type === "fee" ? "cost" : "",
      describeWithPrice(e),
      e.txid ?? "",
    ],
  },
  {
    id: "cointracker",
    label: "CoinTracker",
    about: "CoinTracker's own columns: Received and Sent apart. It has none for prices or notes.",
    header: [
      "Date",
      "Received Quantity",
      "Received Currency",
      "Sent Quantity",
      "Sent Currency",
      "Fee Amount",
      "Fee Currency",
      "Tag",
    ],
    row: (e) => [american(e.time), ...received(e), ...sent(e), "", "", e.type === "reward" ? "staking" : ""],
  },
  {
    id: "coinledger",
    label: "CoinLedger",
    about: "CoinLedger's own columns: Sent and Received apart. The price of one FLUX is in each description.",
    header: [
      "Date (UTC)",
      "Platform (Optional)",
      "Asset Sent",
      "Amount Sent",
      "Asset Received",
      "Amount Received",
      "Fee Currency (Optional)",
      "Fee Amount (Optional)",
      "Type",
      "Description (Optional)",
      "TxHash (Optional)",
    ],
    row: (e) => {
      // A fee on its own goes in the fee columns alone, under their own type.
      const alone = e.type === "fee";
      const [sentAmount, sentCoin] = alone ? ["", ""] : sent(e);
      const [receivedAmount, receivedCoin] = received(e);
      return [
        american(e.time),
        "Flux",
        sentCoin,
        sentAmount,
        receivedCoin,
        receivedAmount,
        ...(alone ? [COIN, flux(e.fee)] : ["", ""]),
        COINLEDGER[e.type],
        describeWithPrice(e),
        e.txid ?? "",
      ];
    },
  },
  {
    id: "summ",
    label: "Summ",
    about: "Summ's own columns, with the price of one FLUX as the reference price.",
    header: [
      "Timestamp (UTC)",
      "Type",
      "Base Currency",
      "Base Amount",
      "Quote Currency (Optional)",
      "Quote Amount (Optional)",
      "Fee Currency (Optional)",
      "Fee Amount (Optional)",
      "From (Optional)",
      "To (Optional)",
      "Blockchain (Optional)",
      "ID (Optional)",
      "Description (Optional)",
      "Reference Price Per Unit (Optional)",
      "Reference Price Currency (Optional)",
    ],
    row: (e) => {
      const alone = e.type === "fee";
      const other = e.counterparties[0] ?? "";
      return [
        iso(e.time),
        SUMM[e.type],
        COIN,
        flux(alone ? e.fee : e.amount),
        "",
        "",
        ...(!alone && e.fee > 0n ? [COIN, flux(e.fee)] : ["", ""]),
        e.type === "received" ? other : "",
        e.type === "sent" ? other : "",
        "",
        e.txid ?? "",
        describe(e),
        ...(e.price === null ? ["", ""] : [rate(e.price), "USD"]),
      ];
    },
  },
  {
    id: "sheet",
    label: "Spreadsheet",
    about: "For reading and your own sums: one amount a row, in or out, with its price and value.",
    header: [
      "Date (UTC)",
      "Type",
      "Direction",
      "Amount (FLUX)",
      "Network fee (FLUX)",
      "Price (USD)",
      "Value (USD)",
      "Other side",
      "Block",
      "Transaction ID",
      "Note",
    ],
    row: (e) => [
      iso(e.time),
      SHEET[e.type],
      incoming(e) ? "In" : "Out",
      e.type === "fee" ? "" : flux(e.amount),
      e.fee > 0n ? flux(e.fee) : "",
      e.price === null ? "" : rate(e.price),
      e.value === null ? "" : money(e.value),
      e.counterparties[0] ?? "",
      e.height === null ? "" : String(e.height),
      e.txid ?? "",
      describe(e),
    ],
  },
];

/** One field of a CSV file. A leading =, +, - or @ is defused, since spreadsheets would run it as a formula. */
export function csvField(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export const toCsv = (format: Format, entries: readonly Entry[]): string =>
  [format.header, ...entries.map((e) => format.row(e))].map((row) => `${row.map(csvField).join(",")}\r\n`).join("");
