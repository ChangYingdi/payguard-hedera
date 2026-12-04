import { formatHbar, loadEnv, operatorKeyFile, payeeKeyFile } from "./config.js";
import { balanceTinybar, buildClient } from "./hedera.js";
import { loadKeyFile } from "./wallet.js";

loadEnv();

const op = loadKeyFile(operatorKeyFile());
if (!op.raw.accountId) {
  console.log("operator: no testnet account id yet (account not created/funded)");
  process.exit(0);
}
const client = buildClient(op.raw.accountId, op.privateKey);
console.log(`operator ${op.raw.accountId}: ${formatHbar(await balanceTinybar(client, op.raw.accountId))}`);

const payee = loadKeyFile(payeeKeyFile());
if (payee.raw.accountId) {
  console.log(`payee    ${payee.raw.accountId}: ${formatHbar(await balanceTinybar(client, payee.raw.accountId))}`);
} else {
  console.log("payee: no testnet account id yet");
}
client.close();
