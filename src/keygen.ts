import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { PrivateKey } from "@hashgraph/sdk";
import { loadEnv, operatorKeyFile, payeeKeyFile } from "./config.js";

/**
 * Generates the two testnet-only keypairs for the demo (agent operator +
 * service payee) into their isolated key files. Refuses to overwrite.
 * Prints ONLY the public keys and file paths — never a private key.
 */
loadEnv();

function generate(path: string, label: string, kind: "ECDSA" | "ED25519"): void {
  if (existsSync(path)) {
    console.log(`${label}: key file already exists, not overwriting: ${path}`);
    const existing = JSON.parse(readFileSync(path, "utf8")) as { publicKey: string };
    const key = PrivateKey.fromStringDer(
      (JSON.parse(readFileSync(path, "utf8")) as { privateKey: string }).privateKey,
    );
    console.log(`${label}: public key (DER hex): ${existing.publicKey}`);
    if (kind === "ECDSA") console.log(`${label}: EVM address: 0x${key.publicKey.toEvmAddress()}`);
    return;
  }
  const key = kind === "ECDSA" ? PrivateKey.generateECDSA() : PrivateKey.generateED25519();
  const body = {
    accountId: null,
    privateKey: key.toStringDer(),
    publicKey: key.publicKey.toStringDer(),
  };
  writeFileSync(path, JSON.stringify(body, null, 2) + "\n", { mode: 0o600 });
  console.log(`${label}: wrote ${path} (mode 600)`);
  console.log(`${label}: public key (DER hex): ${body.publicKey}`);
  if (kind === "ECDSA") console.log(`${label}: EVM address: 0x${key.publicKey.toEvmAddress()}`);
}

// Both keys are ECDSA, so both accounts have EVM addresses:
// - the operator: the anonymous Hedera faucet auto-creates and funds an
//   account from an EVM address, and completing that account means signing
//   with the ECDSA key behind the address;
// - the payee: the JSON-RPC Relay route (src/agent-relay.ts) creates its
//   account by transferring to its EVM address (a hollow account, completed
//   when the payee first signs). The native route can equally create it
//   with a plain AccountCreateTransaction — an ECDSA key works for both.
generate(operatorKeyFile(), "operator", "ECDSA");
generate(payeeKeyFile(), "payee", "ECDSA");
