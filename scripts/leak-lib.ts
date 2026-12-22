/** What `bun run leak:check` looks for: the maintainer's own private words in files to publish. */

/** The company's name where it belongs: the owner, the repo and the website. */
const ALLOWED = /Voidforge Limited|voidforgenz\/rig|voidforge\.nz/g;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The words of a full name worth looking for; two letters match too much. */
export function nameWords(name: string): string[] {
  return name.split(/[^\p{L}]+/u).filter((w) => w.length >= 3);
}

/** `line:word number` per hit. The word itself is left out, so the output can be shared. */
export function findLeaks(text: string, words: readonly string[]): string[] {
  const patterns = words.map(
    (w) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(w)}(?![\\p{L}\\p{N}])`, "iu"),
  );
  return text.split(/\r?\n/).flatMap((raw, i) => {
    const line = raw.replace(ALLOWED, "");
    return patterns.flatMap((re, n) => (re.test(line) ? [`${i + 1}: private word ${n + 1}`] : []));
  });
}
