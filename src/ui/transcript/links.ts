import { openCommand } from "../../platform/open.ts";

/** A link in Claude's markdown: the text shown, and where it goes. */
export interface Link {
  label: string;
  url: string;
  /** Where a click goes when `label` and `url` are the masked text on screen (redacted mode). */
  target?: string;
}

const LABELLED = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g;
const BARE = /https?:\/\/[^\s<>[\]`]+/g;
/** Markdown emphasis inside a label, which the screen doesn't show. */
const EMPHASIS = /[*_`~]/g;
/** Punctuation that ends a sentence rather than the URL. */
const TRAILING = /[.,;:!?'"]+$/;

/** Sentence punctuation off the end of a bare URL, and a `)` that closes text around it, not a `(` in it. */
function trimUrl(raw: string): string {
  let url = raw;
  for (;;) {
    const next = url.replace(TRAILING, "");
    const opens = next.split("(").length;
    const closes = next.split(")").length;
    url = next.endsWith(")") && closes > opens ? next.slice(0, -1) : next;
    if (url === next) return url;
  }
}

/** `[label](url)` links, then bare http(s) URLs outside them, in the order they appear. */
export function markdownLinks(text: string): Link[] {
  const found: Array<Link & { at: number }> = [];
  const rest = text.replace(LABELLED, (whole, label: string, url: string, at: number) => {
    found.push({ label: label.replace(EMPHASIS, ""), url, at });
    return " ".repeat(whole.length);
  });
  for (const match of rest.matchAll(BARE)) {
    const url = trimUrl(match[0]);
    found.push({ label: url, url, at: match.index });
  }
  return found.sort((a, b) => a.at - b.at).map(({ label, url }) => ({ label, url }));
}

/**
 * The links as drawn in `shown` (masked prose), each targeting the same link in `real`. Masking
 * neither adds nor removes a link; if the counts differ anyway, no link opens rather than a wrong one.
 */
export function shownLinks(shown: string, real: string): Link[] {
  const drawn = markdownLinks(shown);
  const targets = markdownLinks(real);
  if (drawn.length !== targets.length) return [];
  return drawn.map((link, i) => ({ ...link, target: (targets[i] as Link).url }));
}

/** A captured screen span: its text, its width in cells, and whatever `isLink` needs. */
export interface ScreenSpan {
  text: string;
  width: number;
}

/**
 * The url of the link drawn under screen cell (`col`, `row`), from the captured screen rows.
 * Only link-coloured text counts; the clicked run is joined with link text running on from the
 * row above and below (a wrapped link), then matched against each link's label or url.
 */
export function linkUnder<S extends ScreenSpan>(
  screen: ReadonlyArray<ReadonlyArray<S>>,
  col: number,
  row: number,
  isLink: (span: S) => boolean,
  links: Link[],
  /** The columns to look in, `[from, to)`: the bubble's inside, not the panel beside it. */
  within: [number, number] = [0, Number.POSITIVE_INFINITY],
): string | undefined {
  const rows = screen.map((spans) => between(spans, within));
  const spans = rows[row] ?? [];
  let x = within[0];
  const at = spans.findIndex((span) => {
    const hit = col >= x && col < x + span.width;
    x += span.width;
    return hit;
  });
  const hit = spans[at];
  if (hit === undefined || !isLink(hit) || hit.text.trim() === "") return undefined;
  let start = at;
  while (start > 0 && isLink(spans[start - 1] as S)) start--;
  let end = at;
  while (end < spans.length - 1 && isLink(spans[end + 1] as S)) end++;
  const before = spans.slice(0, start).every(blank)
    ? trailingLink(rows[row - 1] ?? [], isLink)
    : "";
  const after = spans.slice(end + 1).every(blank) ? leadingLink(rows[row + 1] ?? [], isLink) : "";
  const run = (
    before +
    spans
      .slice(start, end + 1)
      .map((s) => s.text)
      .join("") +
    after
  ).trim();
  const shown = (link: Link) => `${link.label}${link.label === link.url ? "" : ` (${link.url})`}`;
  const matches = links.filter(
    (link) =>
      run.includes(link.url) ||
      link.url.includes(run) ||
      shown(link).includes(run) ||
      run.includes(shown(link)),
  );
  const found = matches[0];
  if (found === undefined) return undefined;
  const opens = (link: Link) => link.target ?? link.url;
  // Masked links can draw alike (`github.com/████/rig` for two owners) yet go to different
  // places; which one was clicked isn't known, so nothing opens rather than a wrong one.
  const ambiguous = matches.some(
    (link) => shown(link) === shown(found) && opens(link) !== opens(found),
  );
  return ambiguous ? undefined : opens(found);
}

/** The spans starting within `[from, to)`, by cell. */
function between<S extends ScreenSpan>(spans: ReadonlyArray<S>, [from, to]: [number, number]): S[] {
  let x = 0;
  return spans.filter((span) => {
    const start = x;
    x += span.width;
    return start >= from && start < to;
  });
}

const blank = (span: ScreenSpan) => span.text.trim() === "";

/** Link text ending a row (after its padding), which a wrapped link continues from. */
function trailingLink<S extends ScreenSpan>(row: ReadonlyArray<S>, isLink: (s: S) => boolean) {
  let last = row.length;
  while (last > 0 && blank(row[last - 1] as S)) last--;
  const spans = row.slice(0, last);
  let i = spans.length;
  while (i > 0 && isLink(spans[i - 1] as S)) i--;
  return spans
    .slice(i)
    .map((s) => s.text)
    .join("")
    .trimStart();
}

/** Link text starting a row (after its padding), which a wrapped link runs on into. */
function leadingLink<S extends ScreenSpan>(row: ReadonlyArray<S>, isLink: (s: S) => boolean) {
  let first = 0;
  while (first < row.length && blank(row[first] as S)) first++;
  const spans = row.slice(first);
  let i = 0;
  while (i < spans.length && isLink(spans[i] as S)) i++;
  return spans
    .slice(0, i)
    .map((s) => s.text)
    .join("")
    .trimEnd();
}

/**
 * Opens a web link in the browser (`openCommand`); anything else is dropped. A failure (no `open`
 * on this machine) goes to `onError` rather than throwing into the click that asked for it.
 */
export function openLink(
  url: string,
  run: (cmd: string[]) => void = (cmd) =>
    void Bun.spawn(cmd, { stdout: "ignore", stderr: "ignore" }),
  onError: (error: unknown) => void = () => {},
  platform: NodeJS.Platform = process.platform,
): void {
  if (!isOpenable(url)) return;
  const cmd = openCommand(url, platform);
  if (cmd === undefined) return;
  try {
    run(cmd);
  } catch (error) {
    onError(error);
  }
}

/** Only web links are handed to the browser; anything else could launch an app or a file. */
export function isOpenable(url: string): boolean {
  return /^https?:\/\/\S+$/.test(url);
}
