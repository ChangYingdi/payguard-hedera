import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { PrivateKey } from "@hashgraph/sdk";

/**
 * Loads a Hedera testnet keypair from an isolated key file (mode 600,
 * outside the repo). File shape:
 *   { "accountId": "0.0.123456" | null, "privateKey": "<DER hex>", "publicKey": "<DER hex>" }
 * accountId is null until the account has been created/funded on testnet;
 * the public key is what faucets and account-creation flows need.
 * The private key never enters the repo, the ledger, or any log line.
 */
export interface KeyFile {
  accountId: string | null;
  privateKey: string;
  publicKey: string;
}

export function loadKeyFile(path: string): { raw: KeyFile; privateKey: PrivateKey } {
  if (!existsSync(path)) throw new Error(`Key file does not exist: ${path}`);
  const raw = JSON.parse(readFileSync(path, "utf8")) as KeyFile;
  if (!raw.privateKey) throw new Error(`Key file has no privateKey: ${path}`);
  const privateKey = PrivateKey.fromStringDer(raw.privateKey);
  const derived = privateKey.publicKey.toStringDer();
  if (raw.publicKey && raw.publicKey.toLowerCase() !== derived.toLowerCase()) {
    throw new Error(`Key file publicKey does not match the private key: ${path}`);
  }
  return { raw, privateKey };
}

export function saveAccountId(path: string, accountId: string): void {
  const raw = JSON.parse(readFileSync(path, "utf8")) as KeyFile;
  raw.accountId = accountId;
  writeFileSync(path, JSON.stringify(raw, null, 2) + "\n", { mode: 0o600 });
}
