import { ethers } from "ethers";
import { HASHSCAN_TX_URL, MIRROR_NODE_URL } from "./config.js";
import type { SpendJournal } from "./journal.js";
import { reviewPayment, type PaymentIntent, type SpendingPolicy } from "./policy.js";

/**
 * The Hedera JSON-RPC Relay rail underneath the Payguard engine.
 *
 * Same contract as the native rail (src/hedera.ts), different transport:
 * the policy review runs FIRST, on the plain payment intent. A blocked
 * payment returns before any transaction is built or signed — nothing is
 * broadcast — and the block is written to the journal. Only an approved
 * payment is sent, as a signed EVM transaction through the Hedera JSON-RPC
 * Relay (Hashio, https://testnet.hashio.io) — Hedera's official EVM
 * interface. Same testnet, same accounts, real transactions; the settled
 * payment is recorded with its EVM transaction hash and re-checked against
 * the public mirror node.
 *
 * Why this rail exists alongside the native one: the demo environment's
 * egress cannot carry the native SDK's gRPC (port 50211) — connections are
 * refused by the proxy or answered BUSY by every public node — while
 * HTTPS (443) works. The Relay speaks JSON-RPC over HTTPS, so the guarded
 * payment settles through it instead. The guard engine and the scenario
 * logic are identical for both rails.
 */

export const RELAY_URL = "https://testnet.hashio.io/api";

/** 1 HBAR = 10^8 tinybar = 10^18 weibars, so 1 tinybar = 10^10 weibars. */
export const WEIBAR_PER_TINYBAR = 10n ** 10n;

export function buildRelayWallet(rawPrivateKeyHex: string): ethers.Wallet {
  const provider = new ethers.JsonRpcProvider(RELAY_URL);
  return new ethers.Wallet(rawPrivateKeyHex, provider);
}

export type RelayOutcome =
  | { status: "settled"; txId: string; hashscanUrl: string }
  | { status: "refused"; reason: string };

export async function guardedTransferRelay(args: {
  wallet: ethers.Wallet;
  payeeEvmAddress: string;
  policy: SpendingPolicy;
  journal: SpendJournal;
  intent: PaymentIntent;
}): Promise<RelayOutcome> {
  const { wallet, payeeEvmAddress, policy, journal, intent } = args;

  // 1. Policy review — before anything is built or signed.
  const verdict = reviewPayment(policy, journal, intent);
  if (!verdict.approved) {
    journal.record({
      outcome: "blocked",
      network: intent.network,
      asset: intent.asset,
      amount: intent.amount.toString(),
      recipient: intent.recipient,
      purpose: intent.purpose,
      blockCode: verdict.code,
      blockDetail: verdict.detail,
    });
    return { status: "refused", reason: verdict.detail };
  }

  // 2. Settle through the Relay: a signed EVM transfer of the HBAR amount
  //    (in weibars) to the payee's EVM address.
  const response = await wallet.sendTransaction({
    to: payeeEvmAddress,
    value: intent.amount * WEIBAR_PER_TINYBAR,
  });
  const receipt = await response.wait();
  if (!receipt || receipt.status !== 1) {
    throw new Error(`relay transfer did not succeed: tx ${response.hash}`);
  }

  // 3. Record the settled payment with its transaction hash.
  const txHash = response.hash;
  journal.record({
    outcome: "settled",
    network: intent.network,
    asset: intent.asset,
    amount: intent.amount.toString(),
    recipient: intent.recipient,
    purpose: intent.purpose,
    txRef: txHash,
  });
  return { status: "settled", txId: txHash, hashscanUrl: HASHSCAN_TX_URL + txHash };
}

/** Account lookup on the public mirror node, by account id or EVM address. */
export async function mirrorAccount(
  accountIdOrEvmAddress: string,
): Promise<{ accountId: string; balanceTinybar: bigint } | null> {
  const res = await fetch(`${MIRROR_NODE_URL}/api/v1/accounts/${accountIdOrEvmAddress}`);
  if (!res.ok) return null;
  const body = (await res.json()) as {
    account?: string;
    balance?: { balance?: number };
  };
  if (!body.account || body.balance?.balance === undefined) return null;
  return { accountId: body.account, balanceTinybar: BigInt(body.balance.balance) };
}

/**
 * Independent check via the public mirror node: fetch an EVM transaction's
 * execution record by its hash and return its consensus result. Polls
 * briefly — the mirror node can lag consensus by a few seconds.
 *
 * The lookup goes through the mirror's contract-results index, which is
 * keyed by the EVM transaction hash. (The plain /transactions/{id} endpoint
 * is NOT: it keys on the Hedera transaction id / SHA-384 hash and rejects
 * or misses EVM keccak hashes — verified live against this run's settled
 * transaction.) A contract-results record exists for every Relay-settled
 * transaction, plain HBAR transfers included; status "0x1" is SUCCESS.
 */
export async function mirrorTxResultByHash(
  hash: string,
  attempts = 10,
): Promise<{ result: string; hash: string } | null> {
  for (let i = 0; i < attempts; i++) {
    const res = await fetch(`${MIRROR_NODE_URL}/api/v1/contracts/results/${hash}`);
    if (res.ok) {
      const body = (await res.json()) as { status?: string; hash?: string };
      if (body.status) {
        return {
          result: body.status === "0x1" ? "SUCCESS" : `FAILED (status ${body.status})`,
          hash: body.hash ?? hash,
        };
      }
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  return null;
}
