/** The offer to go on in a fresh session once a task list is done, and the draft it starts from. */
import type { EventLog } from "../../state/event-log.ts";
import { allDone, listKey } from "../../state/fresh-start.ts";
import { handoffPrompt } from "../../state/handoff.ts";
import { recapOf } from "./recap.ts";
import type { Sessions, TabSession } from "./types.ts";

/** A tab's open fresh-start offer. */
interface Offer {
  sessionId: string;
  /** The draft turn, while it runs. */
  drafting?: Promise<void>;
  /** Closed while drafting: the reply is dropped. */
  cancelled?: boolean;
}

export const NO_DRAFT_NOTICE = "Couldn't write a starter prompt; /handoff to try again";

/**
 * The agent text of the last message of the turn that answers `text`, and whether that turn
 * ended normally (`end_turn`, no failure on the way), so the text is whole.
 */
export async function draftReply(session: TabSession, text: string) {
  const from = session.log.all().length;
  await session.controller.prompt(text);
  const sid = session.controller.sessionId;
  const events = session.log.all().slice(from);
  // A prompt the user sent behind it keeps the turn open, so its own request's end counts too.
  const endAt = events.findIndex(
    (e) => (e.type === "turn_end" || e.type === "prompt_end") && e.sessionId === sid,
  );
  const ended = events[endAt];
  const complete =
    (ended?.type === "turn_end" || ended?.type === "prompt_end") &&
    ended.stopReason === "end_turn" &&
    !events.slice(0, endAt).some((e) => e.type === "failure");
  const chunks = events.flatMap((e) =>
    e.type === "message_chunk" &&
    e.role === "agent" &&
    e.sessionId === sid &&
    e.parentToolUseId === undefined
      ? [e]
      : [],
  );
  const lastId = chunks.at(-1)?.messageId;
  const draft = chunks
    .filter((c) => c.messageId === lastId)
    .map((c) => c.text)
    .join("")
    .trim();
  return { draft, complete };
}

export interface FreshStarts {
  /** See `TabManager.offerFreshStart`. */
  offer(tabId: string): void;
  /** A finished list in the session that `log` belongs to. */
  onFinished(log: EventLog): void;
  /** See `TabManager.cancelDraft`. */
  cancelDraft(tabId: string): Promise<void>;
  /** See `TabManager.closeFreshStart`. */
  close(tabId: string): void;
  /** The tab's session went away, and its offer with it; a draft still running is dropped. */
  drop(tabId: string): void;
}

export function createFreshStarts(sessions: Sessions): FreshStarts {
  /** Per tab: the fresh-start offer open for its current session. */
  const offers = new Map<string, Offer>();

  /** The tab's open offer, if it is for the session the tab holds now. */
  const openOffer = (tabId: string) => {
    const offer = offers.get(tabId);
    const session = sessions.get(tabId);
    if (!offer || !session) return undefined;
    if (offer.sessionId === session.controller.sessionId) return { offer, session };
    offers.delete(tabId);
    return undefined;
  };

  const closeOffer = (tabId: string) => {
    const open = openOffer(tabId);
    if (!open) return;
    open.offer.cancelled = true;
    offers.delete(tabId);
    open.session.log.append({
      type: "fresh_start",
      sessionId: open.offer.sessionId,
      phase: "closed",
    });
  };

  /** The tab's offer goes away with its session; a draft still running is dropped. */
  const dropOffer = (tabId: string) => {
    const offer = offers.get(tabId);
    if (offer) offer.cancelled = true;
    offers.delete(tabId);
  };

  const offerFreshStart = (tabId: string) => {
    const session = sessions.get(tabId);
    const sessionId = session?.controller.sessionId;
    if (!session || sessionId === undefined || openOffer(tabId)) return;
    // Only an idle session: a turn still running (or a prompt sent behind it) comes first.
    if (session.controller.status !== "ready") return;
    // A forced offer counts for the list as it stands, so its turn_end doesn't offer again.
    const f = session.finish.state;
    if (f.sessionId === sessionId && allDone(f.entries)) {
      session.finish.state = { ...f, offeredFor: listKey(f.entries) };
    }
    const offer: Offer = { sessionId };
    offers.set(tabId, offer);
    session.log.append({ type: "fresh_start", sessionId, phase: "offered" });
    // A real, hidden Claude turn in this session (its cost is accepted).
    const noDraft = () => {
      closeOffer(tabId);
      session.log.append({ type: "notice", message: NO_DRAFT_NOTICE });
    };
    offer.drafting = draftReply(session, handoffPrompt(recapOf(session.log, sessionId).loops)).then(
      ({ draft, complete }) => {
        offer.drafting = undefined;
        if (offer.cancelled) return;
        // A cut-off draft could be sent unseen (y waits for it), so only a whole one counts.
        if (!complete || draft === "") return noDraft();
        session.log.append({ type: "fresh_start", sessionId, phase: "drafted", draft });
      },
      () => {
        offer.drafting = undefined;
        if (!offer.cancelled) noDraft();
      },
    );
  };

  /** A finished list in the session that `log` belongs to. */
  const offerFor = (log: EventLog) => {
    for (const [tabId, session] of sessions) {
      if (session.log !== log) continue;
      if (session.controller.status === "ready") {
        offerFreshStart(tabId);
      } else {
        // Busy with the next prompt: forget the offer so that prompt's turn_end can make it.
        const { offeredFor: _, ...rest } = session.finish.state;
        session.finish.state = rest;
      }
    }
  };

  return {
    offer: offerFreshStart,
    onFinished: offerFor,
    drop: dropOffer,
    async cancelDraft(tabId) {
      const open = openOffer(tabId);
      if (!open) return;
      const drafting = open.offer.drafting;
      open.offer.cancelled = true;
      if (drafting) {
        await open.session.controller.cancel();
        await drafting;
      }
      closeOffer(tabId);
    },
    close(tabId) {
      const open = openOffer(tabId);
      if (!open) return;
      const drafting = open.offer.drafting;
      closeOffer(tabId);
      if (drafting) void open.session.controller.cancel();
    },
  };
}
