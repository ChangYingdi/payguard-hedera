import { resolve } from "node:path";
import {
  formatHbar,
  HEDERA_NETWORK,
  loadEnv,
  MIRROR_NODE_URL,
  operatorKeyFile,
  payeeKeyFile,
} from "./config.js";
import { SpendJournal } from "./journal.js";
import { hederaTestnetPolicy, type PaymentIntent } from "./policy.js";
import {
  balanceTinybar,
  buildClient,
  createAccount,
  guardedTransfer,
  mirrorTxResult,
} from "./hedera.js";
import { loadKeyFile, saveAccountId } from "./wallet.js";

/**
 * The demo job — an agent paying for work on Hedera testnet, behind Payguard.
 *
 * A builder agent (the operator account) hires a service agent (the payee
 * account) for small tasks. Every payment the agent wants to make goes
 * through the guard first:
 *
 *   A. an in-policy payment (0.004 HBAR, allowlisted payee) — settled on
 *      Hedera testnet, transaction id + HashScan link printed and verified
 *      against the public mirror node;
 *   B. an over-cap payment (0.06 HBAR) — refused by the guard BEFORE
 *      signing; nothing is broadcast;
 *   C. a payment to a payee outside the allowlist — refused the same way.
 *
 * Settled payments and refusals both land in the append-only ledger
 * (data/ledger.jsonl). Testnet only: no real funds exist here.
 */

loadEnv();
const TASK = "https://payguard.local/tasks/hedera-market-brief-001";

const op = loadKeyFile(operatorKeyFile());
if (!op.raw.accountId) {
  console.error(
    "operator has no Hedera testnet account id yet.\n" +
      "Fund/create it first (see README > Setup): the operator public key is in the key file.\n" +
      `public key: ${op.raw.publicKey}`,
  );
  process.exit(2);
}
const operatorId = op.raw.accountId;
const client = buildClient(operatorId, op.privateKey);
const journal = new SpendJournal(resolve(process.cwd(), "data/ledger.jsonl"));

// The payee account is created once, on testnet, funded by the operator.
const payee = loadKeyFile(payeeKeyFile());
let payeeId = payee.raw.accountId;
if (!payeeId) {
  console.log("payee: creating service account on testnet (initial balance 0.1 HBAR)…");
  payeeId = await createAccount(client, payee.privateKey.publicKey, 10_000_000n);
  saveAccountId(payeeKeyFile(), payeeId);
  console.log(`payee: created ${payeeId}`);
}

const policy = hederaTestnetPolicy([payeeId]);
console.log(`agent (operator): ${operatorId} — balance ${formatHbar(await balanceTinybar(client, operatorId))}`);
console.log(`payee (service):  ${payeeId} — balance ${formatHbar(await balanceTinybar(client, payeeId))}`);
console.log(
  `guard: max ${formatHbar(policy.singlePaymentLimit)}/payment, ${formatHbar(policy.dailyLimit)}/day, ` +
    `network ${HEDERA_NETWORK}, payee pinned to ${payeeId}`,
);

function intent(overrides: Partial<PaymentIntent>): PaymentIntent {
  return {
    network: HEDERA_NETWORK,
    asset: "HBAR",
    amount: 400_000n, // 0.004 HBAR
    recipient: payeeId as string,
    purpose: TASK,
    ...overrides,
  };
}

console.log("\nA. in-policy payment: 0.004 HBAR to the allowlisted payee");
const a = await guardedTransfer({
  client,
  operatorId,
  policy,
  journal,
  intent: intent({}),
  memo: "payguard: hedera-market-brief-001",
});
if (a.status === "settled") {
  console.log(`   SETTLED on testnet — tx id ${a.txId}`);
  console.log(`   HashScan: ${a.hashscanUrl}`);
  const check = await mirrorTxResult(MIRROR_NODE_URL, a.txId);
  console.log(
    check
      ? `   mirror node check: result=${check.result} hash=${check.hash}`
      : "   mirror node check: not visible yet (propagation lag), receipt already SUCCESS",
  );
} else {
  console.log(`   REFUSED — ${a.reason}`);
}

console.log("\nB. over-cap payment: 0.06 HBAR (per-payment cap is 0.05 HBAR)");
const b = await guardedTransfer({
  client,
  operatorId,
  policy,
  journal,
  intent: intent({ amount: 6_000_000n }),
  memo: "payguard: oversized order",
});
console.log(
  b.status === "refused"
    ? `   REFUSED before signing — ${b.reason}. Nothing was broadcast.`
    : `   UNEXPECTEDLY SETTLED — ${b.txId}`,
);

console.log("\nC. payment to a payee outside the allowlist (0.0.800)");
const c = await guardedTransfer({
  client,
  operatorId,
  policy,
  journal,
  intent: intent({ recipient: "0.0.800" }),
  memo: "payguard: unknown payee",
});
console.log(
  c.status === "refused"
    ? `   REFUSED before signing — ${c.reason}. Nothing was broadcast.`
    : `   UNEXPECTEDLY SETTLED — ${c.txId}`,
);

console.log(`\npayee balance now: ${formatHbar(await balanceTinybar(client, payeeId))}`);
console.log(`ledger: ${resolve(process.cwd(), "data/ledger.jsonl")}`);
client.close();
