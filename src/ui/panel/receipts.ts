/**
 * The ASSUMPTIONS section as receipts: each observer guess shows the
 * evidence it came from, a short quote from the message or tool call it cites. Claude's own
 * `Assumption:` lines are their own evidence and quote nothing.
 */
import { ASSUMPTION_LINE, type AssumptionEntry } from "../../state/assumptions.ts";
import { splitReaction } from "../../state/reactions.ts";
import type { TranscriptState } from "../../state/transcript.ts";

/** What a citation points at in a transcript. */
export type Cited = { kind: "message"; text: string } | { kind: "tool"; title: string };

/** `self`: Claude stated it; `unknown`: none of its citations is in a transcript any more. */
export type ReceiptFrom = "self" | "message" | "tool" | "unknown";

export interface Receipt {
  from: ReceiptFrom;
  quote?: string;
}

const STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "not",
  "but",
  "with",
  "that",
  "this",
  "are",
  "was",
  "its",
  "from",
  "into",
  "then",
]);

const words = (text: string) =>
  new Set(
    (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => w.length > 2 && !STOPWORDS.has(w)),
  );

/** A message's sentences in order: lines split at sentence ends, list markers and marks dropped. */
function sentences(text: string): string[] {
  return text
    .split("\n")
    .filter((line) => !ASSUMPTION_LINE.test(line))
    .map((line) => line.replace(/^\s*(?:[-*]|\d+\.)\s+/, "").replace(/\*\*|`/g, ""))
    .flatMap((line) => line.split(/(?<=[.!?])\s+/))
    .map((s) => s.trim())
    .filter(Boolean);
}

/** The sentence sharing the most words with `claim`; ties go to the earlier, none to the first. */
export function bestSentence(text: string, claim: string): string {
  const all = sentences(text);
  const wanted = words(claim);
  let best = all[0] ?? "";
  let score = 0;
  for (const sentence of all) {
    const have = words(sentence);
    const n = [...wanted].filter((w) => have.has(w)).length;
    if (n > score) {
      best = sentence;
      score = n;
    }
  }
  return best;
}

/** The quote for an assumption, from the first of its citations `find` still knows. */
export function receiptOf(
  entry: AssumptionEntry,
  find: (id: string) => Cited | undefined,
): Receipt {
  if (entry.source === "agent") return { from: "self" };
  for (const id of entry.cites) {
    const cited = find(id);
    if (cited?.kind === "message") {
      const quote = bestSentence(cited.text, entry.text);
      return quote ? { from: "message", quote } : { from: "message" };
    }
    if (cited?.kind === "tool") return { from: "tool", quote: cited.title };
  }
  return { from: "unknown" };
}

/** What `id` (an agent message id or a toolCallId) points at in `tr`, if it is there. */
export function citedIn(tr: TranscriptState, id: string): Cited | undefined {
  const at = tr.index[`tool:${id}`];
  const tool = at === undefined ? undefined : tr.items[at];
  if (tool?.kind === "tool") return { kind: "tool", title: tool.title };
  const message = tr.items.find(
    (i) => i.kind === "agent" && "messageId" in i && i.messageId === id,
  );
  return message?.kind === "agent"
    ? { kind: "message", text: splitReaction(message.text).body }
    : undefined;
}

/** The muted line under a receipt, before its age. */
export function sourceLabel(from: ReceiptFrom): string {
  switch (from) {
    case "self":
      return "stated by Claude";
    case "message":
      return "observer, from Claude's message";
    case "tool":
      return "observer, from a tool call";
    case "unknown":
      return "guessed by the observer";
  }
}
