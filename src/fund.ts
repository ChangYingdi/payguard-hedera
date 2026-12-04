import { loadEnv, MIRROR_NODE_URL, operatorKeyFile } from "./config.js";
import { loadKeyFile, saveAccountId } from "./wallet.js";

loadEnv();

/**
 * Post-faucet resolver. After the operator's EVM address has been funded at
 * the Hedera testnet faucet (which auto-creates a hollow account for it),
 * this looks the account up on the public mirror node, records its account
 * id in the key file, and prints the balance. Run: npx tsx src/fund.ts
 */
import { PrivateKey } from "@hashgraph/sdk";

const { raw } = loadKeyFile(operatorKeyFile());
if (raw.accountId) {
  console.log(`operator account id already recorded: ${raw.accountId}`);
}
const key = PrivateKey.fromStringDer(raw.privateKey);
const evm = `0x${key.publicKey.toEvmAddress()}`;

const res = await fetch(`${MIRROR_NODE_URL}/api/v1/accounts/${evm}`);
if (res.status === 404) {
  console.log(`no testnet account for ${evm} yet — the faucet has not funded this address.`);
  process.exit(1);
}
if (!res.ok) throw new Error(`mirror node answered HTTP ${res.status}`);
const body = (await res.json()) as {
  account: string;
  balance?: { balance?: number };
  key?: unknown;
  evm_address?: string;
};
console.log(`mirror node: account ${body.account}, evm_address ${body.evm_address ?? evm}`);
console.log(`balance: ${((body.balance?.balance ?? 0) / 1e8).toFixed(8)} HBAR`);
console.log(`key on account: ${body.key ? "set (account complete)" : "none yet (hollow — completed by its first signed transaction)"}`);
if (!raw.accountId) {
  saveAccountId(operatorKeyFile(), body.account);
  console.log(`saved account id ${body.account} to the operator key file.`);
}
