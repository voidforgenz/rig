/**
 * Dropped files reach the terminal as a bracketed paste of their paths. A paste counts as image
 * attachments only when every word of it is an absolute image path; anything
 * else stays text.
 */
import { isAbsolutePath, isHomePath } from "../platform/paths.ts";

const MIME_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

export function mimeTypeOf(path: string): string | undefined {
  const ext = /\.([^./]+)$/.exec(path)?.[1]?.toLowerCase();
  return ext === undefined ? undefined : MIME_TYPES[ext];
}

/**
 * Shell-style words: ASCII whitespace splits, quotes group, a backslash escapes the next character.
 * Not `\s`: macOS screenshot names put an unescaped U+202F before AM/PM, and `\s` matches it.
 * On win32 a backslash is a separator and `'` may sit in a name, so only `"` groups (assumed from
 * Windows Terminal, which quotes a dropped path that holds a space; unverified).
 */
function words(text: string, platform: NodeJS.Platform): string[] | undefined {
  const win = platform === "win32";
  const out: string[] = [];
  let word = "";
  let inWord = false;
  let quote: string | undefined;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (quote !== undefined) {
      if (c === quote) quote = undefined;
      else word += c;
    } else if ((c === "'" && !win) || c === '"') {
      quote = c;
      inWord = true;
    } else if (c === "\\" && !win && i + 1 < text.length) {
      word += text[++i];
      inWord = true;
    } else if (c === " " || c === "\t" || c === "\n" || c === "\r") {
      if (inWord) out.push(word);
      word = "";
      inWord = false;
    } else {
      word += c;
      inWord = true;
    }
  }
  if (quote !== undefined) return undefined;
  if (inWord) out.push(word);
  return out;
}

function toPath(word: string, home: string, platform: NodeJS.Platform): string | undefined {
  // Windows paths come back with backslashes only, the form Windows gives them.
  const native = (path: string) => (platform === "win32" ? path.replace(/\//g, "\\") : path);
  if (word.startsWith("file://")) {
    try {
      const url = new URL(word);
      const path = decodeURIComponent(url.pathname);
      if (platform !== "win32") return path;
      // `file:///C:/a.png` is `C:\a.png`; `file://server/share/a.png` is `\\server\share\a.png`.
      const host = url.host === "localhost" ? "" : url.host;
      return native(host ? `//${host}${path}` : path.replace(/^\/(?=[A-Za-z]:)/, ""));
    } catch {
      return undefined;
    }
  }
  if (word !== "~" && isHomePath(word, platform)) return native(home + word.slice(1));
  return isAbsolutePath(word, platform) ? native(word) : undefined;
}

/** The image paths a paste consists of, or undefined when it is anything else. */
export function imagePathsFromPaste(
  text: string,
  home: string,
  platform: NodeJS.Platform = process.platform,
): string[] | undefined {
  const list = words(text, platform);
  if (list === undefined || list.length === 0) return undefined;
  const paths: string[] = [];
  for (const word of list) {
    const path = toPath(word, home, platform);
    if (path === undefined || mimeTypeOf(path) === undefined) return undefined;
    paths.push(path);
  }
  return paths;
}
