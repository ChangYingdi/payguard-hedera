import { formatHbar } from "./config.js";
import type { SpendJournal } from "./journal.js";

/**
 * Payguard's policy engine, written for Hedera.
 *
 * The design follows an older open-source Payguard we shipped on Celo —
 * same idea, same limits — but this implementation is new: the policy is
 * a validated object rather than a bag of fields, a refusal names the
 * rule that fired (a BlockCode, not just a sentence), and the checks run
 * as an explicit pipeline of small rules, evaluated in order, first
 * failure wins.
 *
 * The one property everything else serves: reviewPayment() runs on a
 * plain, unsigned description of a payment. A blocked payment is stopped
 * here, before any rail builds or signs a transaction — the rails call
 * this first and only proceed on an approved verdict.
 */

/** A payment the agent would like to make, described but not yet signed. */
export interface PaymentIntent {
  /** Network identifier, e.g. "hedera:testnet". */
  network: string;
  /** Asset symbol, e.g. "HBAR". Compared case-insensitively. */
  asset: string;
  /** Amount in tinybar (1 HBAR = 10^8 tinybar). */
  amount: bigint;
  /** Recipient account id, e.g. "0.0.11733180". */
  recipient: string;
  /** Descriptor URL of the work being paid for; its host is allowlisted. */
  purpose: string;
}

/** The rule that stopped a payment. Stable codes, safe to log and test. */
export type BlockCode =
  | "network-not-permitted"
  | "asset-not-permitted"
  | "purpose-unreadable"
  | "purpose-host-not-permitted"
  | "recipient-not-pinned"
  | "amount-not-positive"
  | "over-single-payment-limit"
  | "over-daily-limit";

export type Verdict =
  | {
      approved: true;
      /** Settled total for today (UTC) before this payment, in tinybar. */
      settledToday: bigint;
      /** Daily budget left after this payment, in tinybar. */
      headroomAfter: bigint;
    }
  | { approved: false; code: BlockCode; detail: string };

export interface PolicySpec {
  singlePaymentLimit: bigint;
  dailyLimit: bigint;
  networks: Iterable<string>;
  assets: Iterable<string>;
  purposeHosts: Iterable<string>;
  /** If non-empty, payments may only go to these recipients. */
  pinnedRecipients?: Iterable<string>;
}

/**
 * An immutable spending policy. Construction validates the invariants a
 * policy must satisfy to mean anything at all — positive limits, a daily
 * limit that can fit at least one largest-allowed payment, and non-empty
 * network/asset lists — so a nonsense policy fails loudly at startup
 * instead of quietly approving (or refusing) everything at runtime.
 */
export class SpendingPolicy {
  readonly singlePaymentLimit: bigint;
  readonly dailyLimit: bigint;
  private readonly networks: ReadonlySet<string>;
  private readonly assets: ReadonlySet<string>;
  private readonly purposeHosts: ReadonlySet<string>;
  private readonly pinned: ReadonlySet<string>;

  constructor(spec: PolicySpec) {
    if (spec.singlePaymentLimit <= 0n) {
      throw new Error("policy: single-payment limit must be positive");
    }
    if (spec.dailyLimit < spec.singlePaymentLimit) {
      throw new Error("policy: daily limit must fit at least one largest single payment");
    }
    this.networks = new Set(spec.networks);
    this.assets = new Set([...spec.assets].map((a) => a.toUpperCase()));
    if (this.networks.size === 0 || this.assets.size === 0) {
      throw new Error("policy: network and asset lists must not be empty");
    }
    this.purposeHosts = new Set([...spec.purposeHosts].map((h) => h.toLowerCase()));
    this.pinned = new Set([...(spec.pinnedRecipients ?? [])].map((r) => r.toLowerCase()));
    this.singlePaymentLimit = spec.singlePaymentLimit;
    this.dailyLimit = spec.dailyLimit;
  }

  permitsNetwork(network: string): boolean {
    return this.networks.has(network);
  }

  permitsAsset(asset: string): boolean {
    return this.assets.has(asset.toUpperCase());
  }

  permitsPurposeHost(host: string): boolean {
    return this.purposeHosts.has(host.toLowerCase());
  }

  /** True when the recipient is pinned, or when the policy pins nobody. */
  permitsRecipient(recipient: string): boolean {
    return this.pinned.size === 0 || this.pinned.has(recipient.toLowerCase());
  }

  get pinnedRecipients(): string[] {
    return [...this.pinned];
  }
}

type RuleContext = {
  policy: SpendingPolicy;
  journal: SpendJournal;
  intent: PaymentIntent;
  utcToday: string;
};

type Rule = (ctx: RuleContext) => { code: BlockCode; detail: string } | null;

const networkRule: Rule = ({ policy, intent }) =>
  policy.permitsNetwork(intent.network)
    ? null
    : {
        code: "network-not-permitted",
        detail: `network "${intent.network}" is not on the policy's network list`,
      };

const assetRule: Rule = ({ policy, intent }) =>
  policy.permitsAsset(intent.asset)
    ? null
    : {
        code: "asset-not-permitted",
        detail: `asset "${intent.asset}" is not on the policy's asset list`,
      };

const purposeRule: Rule = ({ policy, intent }) => {
  let host: string;
  try {
    host = new URL(intent.purpose).host;
  } catch {
    return {
      code: "purpose-unreadable",
      detail: `purpose "${intent.purpose}" is not a URL, so its host cannot be checked`,
    };
  }
  return policy.permitsPurposeHost(host)
    ? null
    : {
        code: "purpose-host-not-permitted",
        detail: `purpose host "${host}" is not on the policy's host list`,
      };
};

const recipientRule: Rule = ({ policy, intent }) =>
  policy.permitsRecipient(intent.recipient)
    ? null
    : {
        code: "recipient-not-pinned",
        detail:
          policy.pinnedRecipients.length === 1
            ? `recipient ${intent.recipient} is not the pinned recipient ${policy.pinnedRecipients[0]}`
            : `recipient ${intent.recipient} is not among the pinned recipients`,
      };

const positiveAmountRule: Rule = ({ intent }) =>
  intent.amount > 0n
    ? null
    : {
        code: "amount-not-positive",
        detail: `amount must be a positive number of tinybar, got ${intent.amount}`,
      };

const singlePaymentRule: Rule = ({ policy, intent }) =>
  intent.amount <= policy.singlePaymentLimit
    ? null
    : {
        code: "over-single-payment-limit",
        detail:
          `amount ${formatHbar(intent.amount)} is over the single-payment ` +
          `limit of ${formatHbar(policy.singlePaymentLimit)}`,
      };

const dailyLimitRule: Rule = ({ policy, journal, intent, utcToday }) => {
  const settled = journal.settledTotalOn(utcToday);
  return settled + intent.amount <= policy.dailyLimit
    ? null
    : {
        code: "over-daily-limit",
        detail:
          `amount ${formatHbar(intent.amount)} on top of today's settled ` +
          `${formatHbar(settled)} would pass the daily limit of ${formatHbar(policy.dailyLimit)}`,
      };
};

/** Check order is part of the policy's meaning: identity of the payment
 *  (where, what, for whom) is judged before its size. */
const RULE_PIPELINE: readonly Rule[] = [
  networkRule,
  assetRule,
  purposeRule,
  recipientRule,
  positiveAmountRule,
  singlePaymentRule,
  dailyLimitRule,
];

/**
 * Judge one payment intent against the policy and the journal.
 * Pure with respect to the network: this function reads the journal and
 * returns a verdict; it never signs, sends or writes anything. Recording
 * the outcome is the caller's job (the rails do it).
 */
export function reviewPayment(
  policy: SpendingPolicy,
  journal: SpendJournal,
  intent: PaymentIntent,
  now: Date = new Date(),
): Verdict {
  const ctx: RuleContext = {
    policy,
    journal,
    intent,
    utcToday: now.toISOString().slice(0, 10),
  };
  for (const rule of RULE_PIPELINE) {
    const hit = rule(ctx);
    if (hit) return { approved: false, ...hit };
  }
  const settledToday = journal.settledTotalOn(ctx.utcToday);
  return {
    approved: true,
    settledToday,
    headroomAfter: policy.dailyLimit - settledToday - intent.amount,
  };
}

/**
 * The policy this demo runs under: native HBAR on Hedera testnet only,
 * 0.05 HBAR per payment and 0.20 HBAR per day — the same limits the Celo
 * build expressed as $0.05 / $0.20, restated in the native unit.
 *
 * The recipient pin defaults to the PAYGUARD_ALLOWED_PAYTO environment
 * variable (comma-separated account ids); callers that create the payee
 * at runtime pass the pin explicitly instead.
 */
export function hederaTestnetPolicy(pinnedRecipients?: Iterable<string>): SpendingPolicy {
  const fromEnv = (process.env.PAYGUARD_ALLOWED_PAYTO ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return new SpendingPolicy({
    singlePaymentLimit: 5_000_000n, // 0.05 HBAR
    dailyLimit: 20_000_000n, // 0.20 HBAR
    networks: ["hedera:testnet"],
    assets: ["HBAR"],
    purposeHosts: ["payguard.local"],
    pinnedRecipients: pinnedRecipients ?? fromEnv,
  });
}
