import { resolve } from "node:path";
import { formatHbar, HEDERA_NETWORK } from "./config.js";
import { SpendJournal } from "./journal.js";
import { hederaTestnetPolicy, reviewPayment, type PaymentIntent } from "./policy.js";

/**
 * DRY RUN — the guard alone, no keys, no network, nothing broadcast.
 *
 * The same three scenarios as the live job, judged by reviewPayment()
 * against a throwaway journal (data/ledger-dryrun.jsonl), so the policy's
 * behaviour can be eyeballed before any testnet account exists. An
 * "approved" line here means "the guard would hand this to a rail for
 * signing" — it is not, and does not claim to be, a testnet transaction.
 * The live run is `npm run job:relay`.
 */
const journal = new SpendJournal(resolve(process.cwd(), "data/ledger-dryrun.jsonl"));
const PAYEE = "0.0.424242"; // stand-in payee, only ever used in this dry run
const policy = hederaTestnetPolicy([PAYEE]);
const TASK = "https://payguard.local/tasks/hedera-market-brief-001";

function intent(overrides: Partial<PaymentIntent>): PaymentIntent {
  return {
    network: HEDERA_NETWORK,
    asset: "HBAR",
    amount: 400_000n,
    recipient: PAYEE,
    purpose: TASK,
    ...overrides,
  };
}

function run(label: string, it: PaymentIntent): void {
  const verdict = reviewPayment(policy, journal, it);
  if (verdict.approved) {
    journal.record({
      outcome: "settled",
      network: it.network,
      asset: it.asset,
      amount: it.amount.toString(),
      recipient: it.recipient,
      purpose: it.purpose,
      txRef: "dry-run",
    });
    console.log(`${label}: APPROVED — would proceed to signing (${formatHbar(it.amount)} to ${it.recipient})`);
  } else {
    journal.record({
      outcome: "blocked",
      network: it.network,
      asset: it.asset,
      amount: it.amount.toString(),
      recipient: it.recipient,
      purpose: it.purpose,
      blockCode: verdict.code,
      blockDetail: verdict.detail,
    });
    console.log(`${label}: BLOCKED before signing [${verdict.code}] — ${verdict.detail}`);
  }
}

console.log("DRY RUN — no testnet account involved, nothing is broadcast.");
run("A. in-policy 0.004 HBAR", intent({}));
run("B. over-limit 0.06 HBAR", intent({ amount: 6_000_000n }));
run("C. unpinned recipient", intent({ recipient: "0.0.800" }));
