import {
  AccountBalanceQuery,
  AccountCreateTransaction,
  AccountId,
  Client,
  Hbar,
  PrivateKey,
  Status,
  TransferTransaction,
} from "@hashgraph/sdk";
import { HASHSCAN_TX_URL } from "./config.js";
import type { SpendJournal } from "./journal.js";
import { reviewPayment, type PaymentIntent, type SpendingPolicy } from "./policy.js";

/**
 * The native Hedera rail underneath the Payguard engine.
 *
 * guardedTransfer is the whole point of the project: the policy review runs
 * FIRST, on the plain payment intent. A blocked payment returns before any
 * transaction object exists — nothing is signed, nothing is broadcast — and
 * the block is written to the journal. Only an approved payment is turned
 * into a TransferTransaction, executed on Hedera testnet, and recorded with
 * its transaction id once the receipt says SUCCESS.
 */

export function buildClient(accountId: string, privateKey: PrivateKey): Client {
  const client = Client.forTestnet();
  client.setOperator(AccountId.fromString(accountId), privateKey);
  return client;
}

export function hashscanTxUrl(txId: string): string {
  // "0.0.123@1700000000.000000001" -> "0.0.123-1700000000-000000001"
  return HASHSCAN_TX_URL + txId.replace("@", "-").replace(/\.(\d+)$/, "-$1");
}

export type TransferOutcome =
  | { status: "settled"; txId: string; hashscanUrl: string }
  | { status: "refused"; reason: string };

export async function guardedTransfer(args: {
  client: Client;
  operatorId: string;
  policy: SpendingPolicy;
  journal: SpendJournal;
  intent: PaymentIntent;
  memo: string;
}): Promise<TransferOutcome> {
  const { client, operatorId, policy, journal, intent, memo } = args;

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

  // 2. Build, sign (via the operator key on the client) and broadcast.
  const amount = Hbar.fromTinybars(intent.amount);
  const tx = new TransferTransaction()
    .addHbarTransfer(AccountId.fromString(operatorId), amount.negated())
    .addHbarTransfer(AccountId.fromString(intent.recipient), amount)
    .setTransactionMemo(memo);
  const response = await tx.execute(client);
  const receipt = await response.getReceipt(client);
  if (receipt.status !== Status.Success) {
    throw new Error(`transfer did not succeed on testnet: status ${receipt.status.toString()}`);
  }

  // 3. Record the settled payment with its transaction id.
  const txId = response.transactionId.toString();
  journal.record({
    outcome: "settled",
    network: intent.network,
    asset: intent.asset,
    amount: intent.amount.toString(),
    recipient: intent.recipient,
    purpose: intent.purpose,
    txRef: txId,
  });
  return { status: "settled", txId, hashscanUrl: hashscanTxUrl(txId) };
}

/** Creates the payee (service) account on testnet, funded by the operator. */
export async function createAccount(
  client: Client,
  publicKey: PrivateKey["publicKey"],
  initialTinybar: bigint,
): Promise<string> {
  const tx = await new AccountCreateTransaction()
    .setKey(publicKey)
    .setInitialBalance(Hbar.fromTinybars(initialTinybar))
    .execute(client);
  const receipt = await tx.getReceipt(client);
  if (receipt.status !== Status.Success || !receipt.accountId) {
    throw new Error(`account creation failed: status ${receipt.status.toString()}`);
  }
  return receipt.accountId.toString();
}

export async function balanceTinybar(client: Client, accountId: string): Promise<bigint> {
  const balance = await new AccountBalanceQuery()
    .setAccountId(AccountId.fromString(accountId))
    .execute(client);
  return BigInt(balance.hbars.toTinybars().toString());
}

/**
 * Independent check via the public mirror node: fetch a transaction by id
 * and return its consensus result, so the demo evidence does not rest on
 * the SDK's receipt alone.
 */
export async function mirrorTxResult(
  mirrorNodeUrl: string,
  txId: string,
): Promise<{ result: string; hash: string } | null> {
  const url = `${mirrorNodeUrl}/api/v1/transactions/${encodeURIComponent(txId)}`;
  const res = await fetch(url);
  if (!res.ok) return null;
  const body = (await res.json()) as {
    transactions?: { result?: string; hash?: string }[];
  };
  const t = body.transactions?.[0];
  if (!t?.result) return null;
  return { result: t.result, hash: t.hash ?? "" };
}
