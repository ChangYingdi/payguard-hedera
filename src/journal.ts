import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { BlockCode } from "./policy.js";

/**
 * The spend journal — Payguard's memory.
 *
 * Every payment the guard has an opinion about leaves exactly one line
 * here: either it settled (with the reference the rail got back from the
 * network) or it was blocked (with the code of the rule that stopped it).
 * The journal is append-only by construction — entries are never edited
 * or removed — because the daily spending limit is only as trustworthy
 * as the record it is counted from. If a day's settled total cannot be
 * replayed from this file, the guard has no business approving anything.
 *
 * One JSON object per line, so the file can be tailed, grepped and
 * replayed with nothing more exotic than a text editor.
 */

export type JournalOutcome = "settled" | "blocked";

export interface JournalEntry {
  /** ISO-8601 timestamp of the decision, UTC. */
  at: string;
  outcome: JournalOutcome;
  network: string;
  /** Asset symbol as the agent named it, e.g. "HBAR". */
  asset: string;
  /** Amount in tinybar, decimal string (JSON has no bigint). */
  amount: string;
  recipient: string;
  /** Descriptor URL of the work being paid for. */
  purpose: string;
  /** Settled entries only: transaction hash / id handed back by the rail. */
  txRef?: string;
  /** Blocked entries only: which rule stopped the payment. */
  blockCode?: BlockCode;
  /** Blocked entries only: the rule's explanation, for humans. */
  blockDetail?: string;
}

/** What a rail hands the journal; the timestamp is stamped here. */
export type JournalDraft = Omit<JournalEntry, "at"> & { at?: string };

export class SpendJournal {
  constructor(private readonly filePath: string) {}

  /** Append one entry. The file (and its directory) is created on first use. */
  record(draft: JournalDraft): JournalEntry {
    const entry: JournalEntry = { ...draft, at: draft.at ?? new Date().toISOString() };
    mkdirSync(dirname(this.filePath), { recursive: true });
    appendFileSync(this.filePath, JSON.stringify(entry) + "\n", "utf8");
    return entry;
  }

  /** All entries, oldest first. A missing file reads as an empty journal. */
  readAll(): JournalEntry[] {
    if (!existsSync(this.filePath)) return [];
    const out: JournalEntry[] = [];
    for (const line of readFileSync(this.filePath, "utf8").split("\n")) {
      if (line.trim().length > 0) out.push(JSON.parse(line) as JournalEntry);
    }
    return out;
  }

  /**
   * Settled total for one UTC day ("2026-12-05"). Blocked entries are
   * deliberately ignored: a payment the guard refused never spent money,
   * so it must not eat into the day's budget.
   */
  settledTotalOn(utcDay: string): bigint {
    let sum = 0n;
    for (const entry of this.readAll()) {
      if (entry.outcome === "settled" && entry.at.slice(0, 10) === utcDay) {
        sum += BigInt(entry.amount);
      }
    }
    return sum;
  }
}
