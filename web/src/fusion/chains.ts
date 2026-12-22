/**
 * The chains FLUX has parallel assets on: their names, the asset's contract on each (from the Flux docs),
 * and where their explorers show an account and a transaction.
 */

export interface Chain {
  name: string;
  /** the asset on that chain: a contract, a mint or an asset number */
  token: string;
  /** an explorer page for an account, where it can show the account's FLUX; null without a working explorer */
  account: (address: string) => string | null;
  transaction: (id: string) => string | null;
}

/** The explorers of the Ethereum family show one token's movements for one holder. */
const evm = (host: string, contract: string) => ({
  token: contract,
  account: (a: string) => `https://${host}/token/${contract}?a=${encodeURIComponent(a)}`,
  transaction: (id: string) => `https://${host}/tx/${encodeURIComponent(id)}`,
});

const paths = (token: string, account: string, transaction: string) => ({
  token,
  account: (a: string) => account + encodeURIComponent(a),
  transaction: (id: string) => transaction + encodeURIComponent(id),
});

export const CHAINS: Record<string, Chain> = {
  // Kadena's explorers closed with the company that ran them.
  kda: { name: "Kadena", token: "runonflux.flux", account: () => null, transaction: () => null },
  eth: { name: "Ethereum", ...evm("etherscan.io", "0x720cd16b011b987da3518fbf38c3071d4f0d1495") },
  bsc: { name: "BNB Chain", ...evm("bscscan.com", "0xaff9084f2374585879e8b434c399e29e80cce635") },
  trx: {
    name: "Tron",
    ...paths(
      "TWr6yzukRwZ53HDe3bzcC8RCTbiKa4Zzb6",
      "https://tronscan.org/#/address/",
      "https://tronscan.org/#/transaction/",
    ),
  },
  sol: {
    name: "Solana",
    ...paths("FLUX1wa2GmbtSB6ZGi2pTNbVCw3zEeKnaPCkPtFXxqXe", "https://solscan.io/account/", "https://solscan.io/tx/"),
  },
  avax: { name: "Avalanche", ...evm("snowtrace.io", "0xc4B06F17ECcB2215a5DBf042C672101Fc20daF55") },
  // Shut down, so its token is not read any more.
  erg: {
    name: "Ergo",
    ...paths(
      "",
      "https://explorer.ergoplatform.com/en/addresses/",
      "https://explorer.ergoplatform.com/en/transactions/",
    ),
  },
  algo: { name: "Algorand", ...paths("1029804829", "https://allo.info/account/", "https://allo.info/tx/") },
  matic: { name: "Polygon", ...evm("polygonscan.com", "0xA2bb7A68c46b53f6BbF6cC91C865Ae247A82E99B") },
  base: { name: "Base", ...evm("basescan.org", "0xb008bdcf9cdff9da684a190941dc3dca8c2cdd44") },
};

export const chainOf = (id: string): Chain =>
  CHAINS[id] ?? { name: id.toUpperCase(), token: "", account: () => null, transaction: () => null };
