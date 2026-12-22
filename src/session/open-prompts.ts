/** The prompts sent and not answered yet, and which of them were taken back. */
import type { PromptRequest } from "@agentclientprotocol/sdk/unstable";
import type { Outgoing } from "./types.ts";

/** Images go out before the text; a prompt of images alone has no text block. */
export function promptBlocks({ text, images }: Outgoing): PromptRequest["prompt"] {
  return [
    ...images.map((a) => ({ type: "image" as const, data: a.data, mimeType: a.mimeType })),
    ...(text === "" && images.length > 0 ? [] : [{ type: "text" as const, text }]),
  ];
}

/** Several messages as one, a blank line between them; undefined when they are all empty. */
export function joined(parts: readonly Outgoing[]): Outgoing | undefined {
  const texts = parts.map((p) => p.text).filter((text) => text.trim() !== "");
  const images = parts.flatMap((p) => p.images);
  return texts.length + images.length === 0 ? undefined : { text: texts.join("\n\n"), images };
}

export function createOpenPrompts() {
  const open = new Map<string, Outgoing>();
  /** Take-backs asked for: whether each one worked. */
  const taking = new Map<string, Promise<boolean>>();
  return {
    add: (key: string, prompt: Outgoing) => void open.set(key, prompt),
    done(key: string) {
      open.delete(key);
      taking.delete(key);
    },
    /** `ask` has the adapter take it back. One request per prompt: a second click gets nothing. */
    async take(key: string, ask: () => Promise<boolean>): Promise<Outgoing | undefined> {
      const prompt = open.get(key);
      if (!prompt || taking.has(key)) return undefined;
      const asked = ask();
      const answer = asked.catch(() => false);
      taking.set(key, answer);
      if (!(await answer)) taking.delete(key);
      return (await asked) ? prompt : undefined;
    },
    /** The prompt's request can end before the take-back is answered, so this waits for that. */
    wasTaken: async (key: string) => (await taking.get(key)) ?? false,
  };
}
