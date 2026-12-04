# Payguard on Hedera

**A pre-payment policy guard for AI agents, on Hedera testnet.**

An AI agent that can pay is an agent that can be drained. Payguard sits
between the agent and its wallet: every payment the agent wants to make is
checked against a written policy *before anything is signed* — network and
asset allowlists, a pinned payee, a per-payment cap, and a daily cap
enforced against an append-only spend ledger. A payment that breaks the
policy is refused with the reason recorded, and never reaches the network.
A payment that passes is broadcast, and its transaction id is written to
the same ledger.

Built for **ETHGlobal Agentic Markets** (Hedera track), starting point
"Extend Open Source": the design follows our own open-source Payguard,
first shipped on Celo guarding x402 payments
([payguard-celo](https://github.com/ChangYingdi/payguard-celo), submitted
to the Celo "Agents Open for Business" hackathon on loops.house). The
policy is the same — same limits, same checks, same order — but the
engine itself was implemented fresh for Hedera during this event:
a validated policy object, an explicit pipeline of small rules with
named refusal codes, and a restructured append-only spend journal
(`src/policy.ts`, `src/journal.ts`). Underneath it sit HBAR transfers on
Hedera testnet. Two rails implement the same guarded-transfer contract —
the native `@hashgraph/sdk` rail (`src/hedera.ts`) and an EVM rail over
the Hedera JSON-RPC Relay (`src/relay.ts`). **The recorded live run for
this submission settles through the JSON-RPC Relay** (Hashio,
`testnet.hashio.io`) — Hedera's official EVM interface; see "Honest
notes" for why.

## What the demo shows

`npm run job:relay` (recorded run; `npm run job` is the same job on the
native rail) runs a builder agent (operator account) hiring a service
agent (payee account) on Hedera **testnet**, with the guard in front:

| # | Scenario | Expected |
|---|----------|----------|
| A | Pay 0.004 HBAR to the allowlisted payee | **Settled** on testnet — transaction hash + HashScan link printed, result re-checked against the public mirror node |
| B | Pay 0.06 HBAR (per-payment cap is 0.05 HBAR) | **Refused before signing** — no transaction is built or broadcast; refusal written to the ledger |
| C | Pay 0.004 HBAR to an account outside the payee pin | **Refused before signing** — same as B |

Policy (mirrors the Celo build's $0.05 / $0.20 in native units):

- network: `hedera:testnet` only — this code never touches mainnet
- asset: native `HBAR` (amounts in tinybar, 1 HBAR = 10⁸ tinybar)
- per-payment cap: 0.05 HBAR · daily cap: 0.20 HBAR (settled spend only,
  counted from the ledger; refusals don't consume budget)
- payee: pinned to the service account created by the demo
- endpoint descriptor: the payment-request the payment settles
  (`payguard.local` task descriptors — the guard checks the descriptor's
  host against its allowlist, the counterpart of the x402 gateway-host
  check in the Celo design)

## Architecture

```
src/
  policy.ts   the policy engine, written for Hedera: SpendingPolicy (a
              validated policy object), reviewPayment() judging a
              PaymentIntent through a pipeline of rules — network/asset
              allowlists, purpose-host allowlist, recipient pin, positive
              amount, per-payment and daily limits — and returning a
              Verdict with a named BlockCode on refusal
  journal.ts  the append-only spend journal: one JSON line per decision
              (settled with its tx reference, or blocked with the rule
              that stopped it); the daily limit is counted from it
  hedera.ts   the native Hedera rail: guardedTransfer() runs
              reviewPayment() FIRST; a refusal returns before a
              TransferTransaction exists. Only a pass is executed and
              recorded with its tx id. Plus account creation, balance
              queries, and an independent mirror-node result check.
  relay.ts    the EVM rail: guardedTransferRelay() — the same contract
              over the Hedera JSON-RPC Relay (ethers). A refusal returns
              before any EVM transaction is built or signed; a pass is
              settled as a signed transfer to the payee's EVM address and
              recorded with its transaction hash. Plus mirror-node
              account lookups and a result check keyed by the EVM hash
              (the mirror's contract-results index).
  agent.ts    the demo job on the native rail: creates the payee account
              once, then runs scenarios A / B / C above
  agent-relay.ts
              the same demo job on the Relay rail — the recorded run.
              Creates the payee account the EVM way (an activation
              transfer to its EVM address), then runs A / B / C.
  verify.ts   standalone mirror-node re-check of a settled transaction
              by its EVM hash (npm run verify -- <hash>)
  fund.ts     post-faucet resolver: looks the operator's auto-created
              account up on the mirror node and records its account id
  balances.ts prints the operator / payee balances (native rail,
              `npm run balances`)
  keygen.ts   generates the two testnet keypairs (both ECDSA, so both
              accounts have EVM addresses — the faucet's auto-create flow
              and the Relay's hollow-account activation both need that)
  wallet.ts   loads key files from OUTSIDE the repo (mode 600)
  config.ts   network constants, .env loader, HBAR formatting
  dryrun.ts   guard-only run of the three scenarios (no keys, no network)
test/
  policy.test.ts  the new engine's eight behavioural tests: caps and
              their boundaries, daily counting from settled entries
              only, allowlists, the recipient pin, policy validation,
              journal replay
```

## Setup

```bash
npm install
cp .env.example .env        # key files live OUTSIDE the repo
npm run keygen              # writes operator/payee keypairs (mode 600)
```

The operator starts as an ECDSA keypair with no account. Fund its EVM
address (printed by `keygen`) at the anonymous Hedera faucet —
<https://portal.hedera.com/faucet> — which auto-creates the account
(the anonymous faucet sends 10 testnet HBAR; the whole demo spends
≈1.25 HBAR, most of it the one-off account-creation fees). Then:

```bash
npm run fund                # resolves + records the account id, prints balance
npm test                    # 8/8 policy tests
npm run job:relay           # the three scenarios, live on testnet via the Relay
npm run job                 # the same job on the native SDK rail (needs gRPC egress)
npm run verify -- <hash>    # re-check a settled tx on the mirror node
npm run balances            # operator / payee balances (native rail)
npm run dryrun              # guard-only scenarios, works with no account
```

## Evidence

- `data/ledger.jsonl` — the append-only journal from the recorded run
  (settled payment with its transaction hash, plus both blocked
  attempts with the rule that stopped each).
- The recorded run (2026-12-05, with the new engine): operator
  `0.0.11732932`, payee `0.0.11733180` (created earlier by an activation
  transfer, tx
  `0x87427c285a1b78735b112a932fe9a7318dafd79b5646c7d3a1871dbb4e539c02`).
  Scenario A settled with tx hash
  `0x21cb864eda0f495ca497af5a42e4cbc76003acac8414212841a3b3c727f559b8` —
  HashScan: <https://hashscan.io/testnet/transaction/0x21cb864eda0f495ca497af5a42e4cbc76003acac8414212841a3b3c727f559b8>.
  Independent mirror-node check: `result=SUCCESS`; the run moved the
  operator 8.75777064 → 8.71576064 HBAR (0.004 payment + 0.03801 fee)
  and the payee 0.104 → 0.108 HBAR (re-check it yourself:
  `npm run verify -- <hash>`). An earlier run of the same job, from
  before the engine rewrite, is archived at `data/ledger-run1.jsonl`
  (its scenario A: tx `0x941ad3c9…`, also SUCCESS on the mirror node).
- The guard's refusal path is structural, not a flag: in both rails, the
  refusal branch returns before any transaction object is constructed.

## Honest notes

- Testnet only, by construction: the native client is
  `Client.forTestnet()`, the Relay endpoint is the testnet Hashio
  endpoint, the policy's network allowlist contains only
  `hedera:testnet`, and the keys were generated for this demo and hold
  nothing but testnet HBAR.
- Private keys never enter this repo: they live in mode-600 files outside
  it, are gitignored everywhere, and are never printed or logged.
- What is new in this repo, all of it Hedera work from this event: the
  policy engine implementation (`policy.ts` / `journal.ts` — the design
  descends from our Celo Payguard, the code does not), both rails,
  Hedera account creation, the faucet/auto-create flow, hollow-account
  completion by first signed transaction, and mirror-node verification.
  The new engine was verified behaviourally equivalent to the design it
  follows: 18 policy inputs, old and new engines agree on every
  approve/block conclusion.
- Why the recorded run settles via the JSON-RPC Relay rather than the
  native SDK: the build environment's network egress cannot carry the
  SDK's gRPC (port 50211) — the proxy refuses the connection and direct
  connections are answered BUSY by every public testnet node — while
  HTTPS works. The Relay is Hedera's official EVM interface over HTTPS:
  same testnet, same accounts, real signed transactions. The native rail
  is kept in the repo and is the same code path minus the transport;
  in the recorded run, the in-script mirror lookup initially used the
  wrong mirror endpoint for an EVM hash (it reported "not visible yet");
  the corrected check ships as `npm run verify` and its post-run output
  is part of the demo video.
