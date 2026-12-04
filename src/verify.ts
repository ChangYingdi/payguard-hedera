import { mirrorTxResultByHash } from "./relay.js";

/**
 * Standalone re-check: look a Relay-settled transaction up on the public
 * mirror node by its EVM hash and print the consensus result, so the demo
 * evidence never rests on the Relay's receipt alone.
 *
 * Usage: npm run verify -- <evm-tx-hash>
 */
const hash = process.argv[2];
if (!hash) {
  console.error("usage: npm run verify -- <evm-tx-hash>");
  process.exit(2);
}
const check = await mirrorTxResultByHash(hash);
if (!check) {
  console.log(`mirror node check: no record found for ${hash}`);
  process.exit(1);
}
console.log(`mirror node check: result=${check.result} hash=${check.hash}`);
process.exit(0);
