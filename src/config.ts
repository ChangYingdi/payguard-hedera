import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

/** Hedera testnet only. This codebase never touches mainnet. */
export const HEDERA_NETWORK = "hedera:testnet" as const;
export const MIRROR_NODE_URL = "https://testnet.mirrornode.hedera.com";
export const HASHSCAN_TX_URL = "https://hashscan.io/testnet/transaction/";

/** Native asset. Amounts are tinybar: 1 HBAR = 10^8 tinybar. */
export const HBAR = "HBAR" as const;
export const TINYBAR_PER_HBAR = 100_000_000n;

export function formatHbar(tinybar: bigint): string {
  const sign = tinybar < 0n ? "-" : "";
  const abs = tinybar < 0n ? -tinybar : tinybar;
  const whole = abs / TINYBAR_PER_HBAR;
  const frac = (abs % TINYBAR_PER_HBAR).toString().padStart(8, "0").replace(/0+$/, "");
  return `${sign}${whole}${frac ? "." + frac : ""} HBAR`;
}

/** Minimal .env loader (KEY=VALUE lines), no dependency. Same as the Celo build. */
export function loadEnv(): void {
  const path = resolve(process.cwd(), ".env");
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

/**
 * Where the operator key file lives. The file sits OUTSIDE the repo by
 * default (project-level secrets/ dir, mode 600) and never enters git,
 * the ledger, or any log line.
 */
export function operatorKeyFile(): string {
  const p = process.env.HEDERA_KEY_FILE;
  if (!p) throw new Error("HEDERA_KEY_FILE is not set (see .env.example).");
  return p;
}

export function payeeKeyFile(): string {
  const p = process.env.PAYEE_KEY_FILE;
  if (!p) throw new Error("PAYEE_KEY_FILE is not set (see .env.example).");
  return p;
}
