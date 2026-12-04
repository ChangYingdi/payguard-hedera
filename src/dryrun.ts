import { resolve } from "node:path";
import { formatHbar, HEDERA_NETWORK } from "./config.js";
import { checkPayment, hederaPolicy, Ledger, type PaymentRequest } from "./guard.js";

/**
 * DRY RUN — guard logic only, no network, no keys, nothing broadcast.
 *
 * Runs the same three scenarios as src/agent.ts through checkPayment and a
 * throwaway ledger (data/ledger-dryrun.jsonl), so the policy behavior can be
 * verified before a testnet account exists. A "settled" line here means
 * "the guard would let this payment through to signing" — it is NOT a
 * testnet transaction. The real run is `npm run job`.
 */
const ledger = new Ledger(resolve(process.cwd(), "data/ledger-dryrun.jsonl"));
const policy = hederaPolicy();
const PAYEE = "0.0.424242"; // placeholder payee for the dry run
policy.allowedPayTo = [PAYEE];
const TASK = "https://payguard.local/tasks/hedera-market-brief-001";

function request(overrides: Partial<PaymentRequest>): PaymentRequest {
  return {
    network: HEDERA_NETWORK,
    asset: "HBAR",
    amountAtomic: 400_000n,
    payTo: PAYEE,
    endpoint: TASK,
    ...overrides,
  };
}

function run(label: string, req: PaymentRequest): void {
  const d = checkPayment(policy, ledger, req);
  if (d.ok) {
    ledger.append({
      ts: new Date().toISOString(),
      kind: "payment",
      network: req.network,
      asset: req.asset,
      amountAtomic: req.amountAtomic.toString(),
      payTo: req.payTo,
      endpoint: req.endpoint,
      txHash: "dry-run",
    });
    console.log(`${label}: PASS — would proceed to signing (${formatHbar(req.amountAtomic)} to ${req.payTo})`);
  } else {
    ledger.append({
      ts: new Date().toISOString(),
      kind: "refusal",
      network: req.network,
      asset: req.asset,
      amountAtomic: req.amountAtomic.toString(),
      payTo: req.payTo,
      endpoint: req.endpoint,
      reason: d.reason,
    });
    console.log(`${label}: REFUSED before signing — ${d.reason}`);
  }
}

console.log("DRY RUN — no testnet account involved, nothing is broadcast.");
run("A. in-policy 0.004 HBAR", request({}));
run("B. over-cap 0.06 HBAR", request({ amountAtomic: 6_000_000n }));
run("C. non-allowlisted payee", request({ payTo: "0.0.800" }));
