import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkPayment, hederaPolicy, Ledger, type PaymentRequest } from "../src/guard.js";

// Same six policy tests as the Celo build, re-pointed at the Hedera policy:
// native HBAR on hedera:testnet, amounts in tinybar (0.05 / 0.20 HBAR caps).
const TASK = "https://payguard.local/tasks/hedera-market-brief-001";
const PAYEE = "0.0.424242";

function tempLedger(): { ledger: Ledger; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "payguard-test-"));
  return { ledger: new Ledger(join(dir, "ledger.jsonl")), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function req(overrides: Partial<PaymentRequest> = {}): PaymentRequest {
  return {
    network: "hedera:testnet",
    asset: "HBAR",
    amountAtomic: 400_000n, // 0.004 HBAR — a small in-policy amount
    payTo: PAYEE,
    endpoint: TASK,
    ...overrides,
  };
}

test("a normal in-policy payment passes", () => {
  const { ledger, cleanup } = tempLedger();
  try {
    assert.equal(checkPayment(hederaPolicy(), ledger, req()).ok, true);
  } finally {
    cleanup();
  }
});

test("per-payment cap refuses an oversized payment", () => {
  const { ledger, cleanup } = tempLedger();
  try {
    const d = checkPayment(hederaPolicy(), ledger, req({ amountAtomic: 6_000_000n })); // 0.06 HBAR
    assert.equal(d.ok, false);
    if (!d.ok) assert.match(d.reason, /per-payment cap/);
  } finally {
    cleanup();
  }
});

test("daily cap counts settled payments from the ledger, not refusals", () => {
  const { ledger, cleanup } = tempLedger();
  try {
    const today = new Date().toISOString().slice(0, 10);
    for (let i = 0; i < 4; i++) {
      ledger.append({
        ts: `${today}T0${i}:00:00.000Z`,
        kind: "payment",
        network: "hedera:testnet",
        asset: "HBAR",
        amountAtomic: "4500000", // 0.045 HBAR
        payTo: PAYEE,
        endpoint: TASK,
      });
    }
    ledger.append({
      ts: `${today}T05:00:00.000Z`,
      kind: "refusal",
      network: "hedera:testnet",
      asset: "HBAR",
      amountAtomic: "99999999",
      payTo: PAYEE,
      endpoint: TASK,
      reason: "test",
    });
    // 4 x 0.045 = 0.18 HBAR settled; one more 0.004 fits, 0.03 does not.
    assert.equal(checkPayment(hederaPolicy(), ledger, req()).ok, true);
    const d = checkPayment(hederaPolicy(), ledger, req({ amountAtomic: 3_000_000n }));
    assert.equal(d.ok, false);
    if (!d.ok) assert.match(d.reason, /daily cap/);
  } finally {
    cleanup();
  }
});

test("allowlist refusals: network, asset, host", () => {
  const { ledger, cleanup } = tempLedger();
  try {
    const policy = hederaPolicy();
    assert.equal(checkPayment(policy, ledger, req({ network: "hedera:mainnet" })).ok, false);
    assert.equal(checkPayment(policy, ledger, req({ asset: "0.0.123456" })).ok, false);
    assert.equal(checkPayment(policy, ledger, req({ endpoint: "https://evil.example/pay" })).ok, false);
  } finally {
    cleanup();
  }
});

test("zero and negative amounts are refused", () => {
  const { ledger, cleanup } = tempLedger();
  try {
    assert.equal(checkPayment(hederaPolicy(), ledger, req({ amountAtomic: 0n })).ok, false);
    assert.equal(checkPayment(hederaPolicy(), ledger, req({ amountAtomic: -1n })).ok, false);
  } finally {
    cleanup();
  }
});

test("payTo pin refuses a payee outside the pin, accepts the pinned one", () => {
  const { ledger, cleanup } = tempLedger();
  try {
    const policy = hederaPolicy();
    policy.allowedPayTo = ["0.0.424242"];
    const bad = checkPayment(policy, ledger, req({ payTo: "0.0.800" }));
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.match(bad.reason, /payTo not allowlisted/);
    assert.equal(checkPayment(policy, ledger, req({ payTo: "0.0.424242" })).ok, true);
  } finally {
    cleanup();
  }
});
