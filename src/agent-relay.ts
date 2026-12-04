import { resolve } from "node:path";
import {
  formatHbar,
  HEDERA_NETWORK,
  loadEnv,
  operatorKeyFile,
  payeeKeyFile,
} from "./config.js";
import { SpendJournal } from "./journal.js";
import { hederaTestnetPolicy, type PaymentIntent } from "./policy.js";
import {
  buildRelayWallet,
  guardedTransferRelay,
  mirrorAccount,
  mirrorTxResultByHash,
  WEIBAR_PER_TINYBAR,
} from "./relay.js";
import { loadKeyFile, saveAccountId } from "./wallet.js";

/**
 * The demo job — same scenarios as src/agent.ts, settled through the
 * Hedera JSON-RPC Relay (Hedera's official EVM interface) instead of the
 * native SDK's gRPC, which this environment's egress cannot carry.
 *
 * A builder agent (the operator account) hires a service agent (the payee
 * account) for small tasks. Every payment the agent wants to make goes
 * through the guard first:
 *
 *   A. an in-policy payment (0.004 HBAR, allowlisted payee) — settled on
 *      Hedera testnet via the Relay, transaction hash + HashScan link
 *      printed and verified against the public mirror node;
 *   B. an over-cap payment (0.06 HBAR) — refused by the guard BEFORE
 *      signing; nothing is broadcast;
 *   C. a payment to a payee outside the allowlist — refused the same way.
 *
 * The payee account is created once, the EVM way: an activation transfer
 * of 0.1 HBAR to its EVM address creates the (hollow) account, and its
 * account id is resolved from the mirror node. That transfer is account
 * setup — the same role the initial balance plays in an
 * AccountCreateTransaction on the native route — not a guarded payment.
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
const operatorEvm = `0x${op.privateKey.publicKey.toEvmAddress()}`;
const wallet = buildRelayWallet(`0x${op.privateKey.toStringRaw()}`);
if (wallet.address.toLowerCase() !== operatorEvm.toLowerCase()) {
  throw new Error("relay wallet address does not match the operator key file");
}
const journal = new SpendJournal(resolve(process.cwd(), "data/ledger.jsonl"));

// The payee account is created once, via an activation transfer (see header).
const payee = loadKeyFile(payeeKeyFile());
const payeeEvm = `0x${payee.privateKey.publicKey.toEvmAddress()}`;
let payeeId = payee.raw.accountId;
if (!payeeId) {
  console.log("payee: creating service account via Relay — activation transfer of 0.1 HBAR to its EVM address…");
  const activation = await wallet.sendTransaction({
    to: payeeEvm,
    value: 10_000_000n * WEIBAR_PER_TINYBAR, // 0.1 HBAR, as on the native route
  });
  const activationReceipt = await activation.wait();
  if (!activationReceipt || activationReceipt.status !== 1) {
    throw new Error(`payee activation transfer did not succeed: ${activation.hash}`);
  }
  let created: { accountId: string; balanceTinybar: bigint } | null = null;
  for (let i = 0; i < 15 && !created; i++) {
    created = await mirrorAccount(payeeEvm);
    if (!created) await new Promise((r) => setTimeout(r, 3000));
  }
  if (!created) throw new Error("payee account not visible on the mirror node after activation");
  payeeId = created.accountId;
  saveAccountId(payeeKeyFile(), payeeId);
  console.log(`payee: created ${payeeId} (activation tx ${activation.hash})`);
}

const policy = hederaTestnetPolicy([payeeId]);
const opBalance = await mirrorAccount(operatorId);
const payeeBalance = await mirrorAccount(payeeId);
console.log(
  `agent (operator): ${operatorId} — balance ${opBalance ? formatHbar(opBalance.balanceTinybar) : "unknown"}`,
);
console.log(
  `payee (service):  ${payeeId} — balance ${payeeBalance ? formatHbar(payeeBalance.balanceTinybar) : "unknown"}`,
);
console.log(
  `guard: max ${formatHbar(policy.singlePaymentLimit)}/payment, ${formatHbar(policy.dailyLimit)}/day, ` +
    `network ${HEDERA_NETWORK}, payee pinned to ${payeeId}`,
);
console.log("settlement rail: Hedera JSON-RPC Relay (testnet.hashio.io) — Hedera's official EVM interface");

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
const a = await guardedTransferRelay({
  wallet,
  payeeEvmAddress: payeeEvm,
  policy,
  journal,
  intent: intent({}),
});
if (a.status === "settled") {
  console.log(`   SETTLED on testnet — tx hash ${a.txId}`);
  console.log(`   HashScan: ${a.hashscanUrl}`);
  const check = await mirrorTxResultByHash(a.txId);
  console.log(
    check
      ? `   mirror node check: result=${check.result} hash=${check.hash}`
      : "   mirror node check: not visible yet (propagation lag), relay receipt already SUCCESS",
  );
} else {
  console.log(`   REFUSED — ${a.reason}`);
}

console.log("\nB. over-cap payment: 0.06 HBAR (per-payment cap is 0.05 HBAR)");
const b = await guardedTransferRelay({
  wallet,
  payeeEvmAddress: payeeEvm,
  policy,
  journal,
  intent: intent({ amount: 6_000_000n }),
});
console.log(
  b.status === "refused"
    ? `   REFUSED before signing — ${b.reason}. Nothing was broadcast.`
    : `   UNEXPECTEDLY SETTLED — ${b.txId}`,
);

console.log("\nC. payment to a payee outside the allowlist (0.0.800)");
const c = await guardedTransferRelay({
  wallet,
  payeeEvmAddress: payeeEvm,
  policy,
  journal,
  intent: intent({ recipient: "0.0.800" }),
});
console.log(
  c.status === "refused"
    ? `   REFUSED before signing — ${c.reason}. Nothing was broadcast.`
    : `   UNEXPECTEDLY SETTLED — ${c.txId}`,
);

const payeeAfter = await mirrorAccount(payeeId);
console.log(`\npayee balance now: ${payeeAfter ? formatHbar(payeeAfter.balanceTinybar) : "unknown"}`);
console.log(`ledger: ${resolve(process.cwd(), "data/ledger.jsonl")}`);
process.exit(0);
