import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Payguard — the pre-payment policy guard.
 *
 * This engine is chain-agnostic and is carried over unchanged from the
 * open-source Payguard build first shipped on Celo (where it guards x402
 * payments); the Hedera build swaps the payment rail underneath it
 * (native HBAR transfers on Hedera testnet) and keeps the guard identical.
 *
 * Every payment the agent wants to make is checked BEFORE anything is signed:
 *   1. the asset and network must be on the allowlist;
 *   2. the payee host must be on the allowlist;
 *   3. the amount must fit the per-payment cap;
 *   4. the amount plus today's settled spend (from the ledger) must fit the daily cap.
 * A payment that fails any check is refused with the reason recorded; a payment
 * that passes is recorded in the append-only ledger once it settles.
 */

export interface PaymentRequest {
  /** Network id, e.g. "hedera:testnet". */
  network: string;
  /** Asset id — "HBAR" for the native asset. */
  asset: string;
  /** Amount in the asset's atomic units (tinybar for HBAR). */
  amountAtomic: bigint;
  /** Recipient — a Hedera account id, e.g. "0.0.123456". */
  payTo: string;
  /** Payment-request descriptor URL — the task this payment settles. */
  endpoint: string;
}

export interface Policy {
  maxPerPaymentAtomic: bigint;
  maxPerDayAtomic: bigint;
  allowedNetworks: string[];
  allowedAssets: string[];
  allowedHosts: string[];
  /** Optional payee pin. Empty means "not pinned" — see checkPayment. */
  allowedPayTo: string[];
}

export interface LedgerEntry {
  ts: string;
  kind: "payment" | "refusal";
  network: string;
  asset: string;
  amountAtomic: string;
  payTo: string;
  endpoint: string;
  txHash?: string;
  reason?: string;
}

export class Ledger {
  constructor(private readonly path: string) {}

  entries(): LedgerEntry[] {
    if (!existsSync(this.path)) return [];
    return readFileSync(this.path, "utf8")
      .split("\n")
      .filter((l) => l.trim().length > 0)
      .map((l) => JSON.parse(l) as LedgerEntry);
  }

  append(entry: LedgerEntry): void {
    mkdirSync(dirname(this.path), { recursive: true });
    appendFileSync(this.path, JSON.stringify(entry) + "\n");
  }

  /** Settled spend (payments only) since the start of the given UTC day. */
  spentOn(dayISO: string): bigint {
    let total = 0n;
    for (const e of this.entries()) {
      if (e.kind === "payment" && e.ts.startsWith(dayISO)) total += BigInt(e.amountAtomic);
    }
    return total;
  }
}

export type Decision = { ok: true } | { ok: false; reason: string };

export function checkPayment(policy: Policy, ledger: Ledger, req: PaymentRequest, now = new Date()): Decision {
  if (!policy.allowedNetworks.includes(req.network)) {
    return { ok: false, reason: `network not allowlisted: ${req.network}` };
  }
  if (!policy.allowedAssets.some((a) => a.toLowerCase() === req.asset.toLowerCase())) {
    return { ok: false, reason: `asset not allowlisted: ${req.asset}` };
  }
  let host: string;
  try {
    host = new URL(req.endpoint).host;
  } catch {
    return { ok: false, reason: `unparseable endpoint: ${req.endpoint}` };
  }
  if (!policy.allowedHosts.includes(host)) {
    return { ok: false, reason: `host not allowlisted: ${host}` };
  }
  // Payee pin: when the policy names payees, the 402's payTo must be one of
  // them. When it does not, the payTo is still pinned by construction in
  // pay.ts (the entry that gets signed must equal the entry that was checked,
  // payTo included) — an unpinned policy trusts the allowlisted host's choice.
  if (
    policy.allowedPayTo.length > 0 &&
    !policy.allowedPayTo.some((p) => p.toLowerCase() === req.payTo.toLowerCase())
  ) {
    return { ok: false, reason: `payTo not allowlisted: ${req.payTo}` };
  }
  if (req.amountAtomic <= 0n) return { ok: false, reason: "amount must be positive" };
  if (req.amountAtomic > policy.maxPerPaymentAtomic) {
    return { ok: false, reason: `amount ${req.amountAtomic} exceeds per-payment cap ${policy.maxPerPaymentAtomic}` };
  }
  const today = now.toISOString().slice(0, 10);
  const spent = ledger.spentOn(today);
  if (spent + req.amountAtomic > policy.maxPerDayAtomic) {
    return {
      ok: false,
      reason: `amount ${req.amountAtomic} plus today's spend ${spent} exceeds daily cap ${policy.maxPerDayAtomic}`,
    };
  }
  return { ok: true };
}

/**
 * Default policy for the Hedera demo job: native HBAR on Hedera testnet.
 *
 * Caps mirror the Celo build's $0.05 / $0.20 in native units — 0.05 HBAR per
 * payment, 0.20 HBAR per day (amounts are tinybar: 1 HBAR = 10^8 tinybar).
 * The payee pin comes from PAYGUARD_ALLOWED_PAYTO (comma-separated Hedera
 * account ids, e.g. "0.0.123456"); the demo's "endpoint" is the payment
 * request descriptor — the task the payment settles — hosted under the
 * payguard.local descriptor domain (see README).
 */
export function hederaPolicy(): Policy {
  return {
    maxPerPaymentAtomic: 5_000_000n, // 0.05 HBAR
    maxPerDayAtomic: 20_000_000n, // 0.20 HBAR
    allowedNetworks: ["hedera:testnet"],
    allowedAssets: ["HBAR"],
    allowedHosts: ["payguard.local"],
    allowedPayTo: (process.env.PAYGUARD_ALLOWED_PAYTO ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0),
  };
}
