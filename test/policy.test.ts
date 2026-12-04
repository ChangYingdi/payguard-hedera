import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SpendJournal } from "../src/journal.js";
import {
  hederaTestnetPolicy,
  reviewPayment,
  SpendingPolicy,
  type PaymentIntent,
} from "../src/policy.js";

/**
 * Behavioural contract of the Hedera policy engine.
 *
 * The policy under test: native HBAR on hedera:testnet, 0.05 HBAR per
 * payment, 0.20 HBAR per day counted from the journal's settled entries.
 * Amounts below are tinybar (1 HBAR = 10^8 tinybar).
 */

const TASK_URL = "https://payguard.local/tasks/hedera-market-brief-001";
const SERVICE = "0.0.424242";

function freshJournal(): { journal: SpendJournal; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "payguard-policy-"));
  return {
    journal: new SpendJournal(join(dir, "journal.jsonl")),
    done: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function intent(overrides: Partial<PaymentIntent> = {}): PaymentIntent {
  return {
    network: "hedera:testnet",
    asset: "HBAR",
    amount: 400_000n, // 0.004 HBAR — comfortably inside every limit
    recipient: SERVICE,
    purpose: TASK_URL,
    ...overrides,
  };
}

function settled(journal: SpendJournal, amount: bigint, at: string): void {
  journal.record({
    at,
    outcome: "settled",
    network: "hedera:testnet",
    asset: "HBAR",
    amount: amount.toString(),
    recipient: SERVICE,
    purpose: TASK_URL,
    txRef: "0xTEST",
  });
}

test("an ordinary in-policy payment is approved, with headroom reported", () => {
  const { journal, done } = freshJournal();
  try {
    const v = reviewPayment(hederaTestnetPolicy(), journal, intent());
    assert.equal(v.approved, true);
    if (v.approved) {
      assert.equal(v.settledToday, 0n);
      assert.equal(v.headroomAfter, 20_000_000n - 400_000n);
    }
  } finally {
    done();
  }
});

test("the single-payment limit blocks 0.06 HBAR but allows exactly 0.05", () => {
  const { journal, done } = freshJournal();
  try {
    const policy = hederaTestnetPolicy();
    const over = reviewPayment(policy, journal, intent({ amount: 6_000_000n }));
    assert.equal(over.approved, false);
    if (!over.approved) assert.equal(over.code, "over-single-payment-limit");

    const atLimit = reviewPayment(policy, journal, intent({ amount: 5_000_000n }));
    assert.equal(atLimit.approved, true);
  } finally {
    done();
  }
});

test("the daily limit is counted from settled entries only, never from blocked ones", () => {
  const { journal, done } = freshJournal();
  try {
    const today = new Date().toISOString().slice(0, 10);
    // Four settled payments of 0.045 HBAR each: 0.18 HBAR of the 0.20 budget gone.
    for (let i = 0; i < 4; i++) settled(journal, 4_500_000n, `${today}T0${i}:15:00.000Z`);
    // A blocked attempt at a huge amount must not consume any budget.
    journal.record({
      at: `${today}T05:15:00.000Z`,
      outcome: "blocked",
      network: "hedera:testnet",
      asset: "HBAR",
      amount: "99999999",
      recipient: SERVICE,
      purpose: TASK_URL,
      blockCode: "over-single-payment-limit",
      blockDetail: "test fixture",
    });
    // Yesterday's settled spend must not leak into today's budget either.
    settled(journal, 19_000_000n, "2020-01-01T00:00:00.000Z");

    const policy = hederaTestnetPolicy();
    assert.equal(reviewPayment(policy, journal, intent()).approved, true); // 0.184 total
    const over = reviewPayment(policy, journal, intent({ amount: 3_000_000n })); // would be 0.21
    assert.equal(over.approved, false);
    if (!over.approved) assert.equal(over.code, "over-daily-limit");
  } finally {
    done();
  }
});

test("identity rules run before size rules: wrong network, asset and host are blocked", () => {
  const { journal, done } = freshJournal();
  try {
    const policy = hederaTestnetPolicy();
    const cases: [Partial<PaymentIntent>, string][] = [
      [{ network: "hedera:mainnet" }, "network-not-permitted"],
      [{ asset: "0.0.123456" }, "asset-not-permitted"],
      [{ purpose: "https://evil.example/pay" }, "purpose-host-not-permitted"],
      [{ purpose: "not a url" }, "purpose-unreadable"],
    ];
    for (const [patch, code] of cases) {
      const v = reviewPayment(policy, journal, intent(patch));
      assert.equal(v.approved, false, JSON.stringify(patch));
      if (!v.approved) assert.equal(v.code, code);
    }
    // Asset symbols compare case-insensitively.
    assert.equal(reviewPayment(policy, journal, intent({ asset: "hbar" })).approved, true);
  } finally {
    done();
  }
});

test("a pinned policy blocks any other recipient and admits the pinned one", () => {
  const { journal, done } = freshJournal();
  try {
    const policy = hederaTestnetPolicy([SERVICE]);
    const stranger = reviewPayment(policy, journal, intent({ recipient: "0.0.800" }));
    assert.equal(stranger.approved, false);
    if (!stranger.approved) assert.equal(stranger.code, "recipient-not-pinned");
    assert.equal(reviewPayment(policy, journal, intent()).approved, true);
  } finally {
    done();
  }
});

test("zero and negative amounts are blocked as not positive", () => {
  const { journal, done } = freshJournal();
  try {
    const policy = hederaTestnetPolicy();
    for (const amount of [0n, -1n, -5_000_000n]) {
      const v = reviewPayment(policy, journal, intent({ amount }));
      assert.equal(v.approved, false);
      if (!v.approved) assert.equal(v.code, "amount-not-positive");
    }
  } finally {
    done();
  }
});

test("a policy that cannot mean anything is rejected at construction", () => {
  assert.throws(
    () =>
      new SpendingPolicy({
        singlePaymentLimit: 0n,
        dailyLimit: 20_000_000n,
        networks: ["hedera:testnet"],
        assets: ["HBAR"],
        purposeHosts: ["payguard.local"],
      }),
    /single-payment limit must be positive/,
  );
  assert.throws(
    () =>
      new SpendingPolicy({
        singlePaymentLimit: 5_000_000n,
        dailyLimit: 4_000_000n, // daily below the single-payment limit
        networks: ["hedera:testnet"],
        assets: ["HBAR"],
        purposeHosts: ["payguard.local"],
      }),
    /daily limit must fit/,
  );
});

test("the journal is append-only and replays the day total faithfully", () => {
  const dir = mkdtempSync(join(tmpdir(), "payguard-journal-"));
  try {
    const path = join(dir, "journal.jsonl");
    const journal = new SpendJournal(path);
    const today = new Date().toISOString().slice(0, 10);
    settled(journal, 100_000n, `${today}T01:00:00.000Z`);
    settled(journal, 250_000n, `${today}T02:00:00.000Z`);
    // A second reader over the same file sees the same history.
    const reread = new SpendJournal(path);
    assert.equal(reread.readAll().length, 2);
    assert.equal(reread.settledTotalOn(today), 350_000n);
    assert.equal(reread.settledTotalOn("1999-12-31"), 0n);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
