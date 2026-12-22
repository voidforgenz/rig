/** Per-tab image bytes, keyed by id; events carry only the refs. */
import type { ImageRef } from "../state/events.ts";
import type { Attachment } from "./load.ts";

export interface AttachmentStore {
  put(attachment: Attachment): ImageRef;
  get(id: string): Attachment | undefined;
}

export function refOf({ id, name, mimeType, width, height }: Attachment): ImageRef {
  return { id, name, mimeType, width, height };
}

export function createAttachmentStore(): AttachmentStore {
  const byId = new Map<string, Attachment>();
  return {
    put(attachment) {
      byId.set(attachment.id, attachment);
      return refOf(attachment);
    },
    get: (id) => byId.get(id),
  };
}
