/**
 * Ctrl+V with an image on the clipboard. Terminals paste text only, so Rig reads the image
 * with the OS's tools (`readClipboardPng` in platform/image-tools.ts).
 */
import { attachBytes, type LoadDeps, type Loaded } from "./load.ts";

export const CLIPBOARD_NAME = "Pasted image";

export async function clipboardImage(
  readPng: () => Promise<Uint8Array | undefined>,
  deps: LoadDeps,
): Promise<Loaded | undefined> {
  const bytes = await readPng();
  return bytes === undefined ? undefined : attachBytes(bytes, CLIPBOARD_NAME, deps);
}
