import { describe, expect, test } from "bun:test";
import {
  isOpenable,
  linkUnder,
  markdownLinks,
  openLink,
  shownLinks,
} from "../../../../src/ui/transcript/links.ts";

/** A captured screen row: each span's text, whether it is link-coloured, and its cell width. */
const row = (...spans: Array<[string, boolean, number?]>) =>
  spans.map(([text, link, width]) => ({ text, link, width: width ?? Bun.stringWidth(text) }));

describe("linkUnder", () => {
  const isLink = (s: { link: boolean }) => s.link;

  test("wide characters before a link don't shift the column", () => {
    const rows = [row(["日本 ", false], ["https://a.b/c", true])];
    expect(linkUnder(rows, 7, 0, isLink, [{ label: "https://a.b/c", url: "https://a.b/c" }])).toBe(
      "https://a.b/c",
    );
  });

  test("a wrapped url opens from its second row", () => {
    const url = "https://example.com/aaaa/bbbb";
    const rows = [row(["see ", false], ["https://example.com/", true]), row(["aaaa/bbbb", true])];
    expect(linkUnder(rows, 3, 1, isLink, [{ label: url, url }])).toBe(url);
  });

  test("the url shown after a label opens it", () => {
    const rows = [row(["docs ", true], ["(https://u.v)", true])];
    const links = [{ label: "docs", url: "https://u.v" }];
    expect(linkUnder(rows, 8, 0, isLink, links)).toBe("https://u.v");
  });

  test("plain text that repeats a label opens nothing", () => {
    const rows = [row(["docs ", true], ["read the docs", false])];
    const links = [{ label: "docs", url: "https://u.v" }];
    expect(linkUnder(rows, 12, 0, isLink, links)).toBeUndefined();
  });

  test("a bold label still matches", () => {
    expect(markdownLinks("[**b**](https://u.v)")).toEqual([{ label: "b", url: "https://u.v" }]);
  });
});

describe("shownLinks", () => {
  const real = "[ask tess](https://a.b/x) and https://github.com/tess/rig";
  const shown = "[ask ████](https://a.b/x) and https://github.com/████/rig";
  const isLink = (s: { link: boolean }) => s.link;

  test("each masked link targets the real url at the same place", () => {
    expect(shownLinks(shown, real)).toEqual([
      { label: "ask ████", url: "https://a.b/x", target: "https://a.b/x" },
      {
        label: "https://github.com/████/rig",
        url: "https://github.com/████/rig",
        target: "https://github.com/tess/rig",
      },
    ]);
  });

  test("a click on the masked run opens the real url", () => {
    const rows = [row(["https://github.com/████/rig", true])];
    expect(linkUnder(rows, 3, 0, isLink, shownLinks(shown, real))).toBe(
      "https://github.com/tess/rig",
    );
    expect(linkUnder(rows, 3, 0, isLink, markdownLinks(real))).toBeUndefined();
  });

  test("two real links that mask alike open nothing, never the other's url", () => {
    const twin = "https://github.com/tess/rig and https://github.com/bobs/rig";
    const masked = "https://github.com/████/rig and https://github.com/████/rig";
    const links = shownLinks(masked, twin);
    const rows = [
      row(
        ["https://github.com/████/rig", true],
        [" and ", false],
        ["https://github.com/████/rig", true],
      ),
    ];
    expect(linkUnder(rows, 3, 0, isLink, links)).toBeUndefined();
    expect(linkUnder(rows, 40, 0, isLink, links)).toBeUndefined();
  });

  test("the same real link drawn twice still opens", () => {
    const same = "https://github.com/tess/rig and https://github.com/tess/rig";
    const masked = "https://github.com/████/rig and https://github.com/████/rig";
    const rows = [row(["https://github.com/████/rig", true])];
    expect(linkUnder(rows, 3, 0, isLink, shownLinks(masked, same))).toBe(
      "https://github.com/tess/rig",
    );
  });

  test("counts that differ give no links, never a wrong one", () => {
    expect(shownLinks("just text", real)).toEqual([]);
  });
});

describe("markdownLinks", () => {
  test("a labelled link gives its label and url", () => {
    expect(markdownLinks("see [the mock](https://claude.ai/artifact/X) now")).toEqual([
      { label: "the mock", url: "https://claude.ai/artifact/X" },
    ]);
  });

  test("a bare url is its own label, without trailing punctuation", () => {
    expect(markdownLinks("report: https://a.b/c.")).toEqual([
      { label: "https://a.b/c", url: "https://a.b/c" },
    ]);
    expect(markdownLinks("(see https://a.b/c), then")).toEqual([
      { label: "https://a.b/c", url: "https://a.b/c" },
    ]);
  });

  test("a url with balanced parentheses keeps them", () => {
    expect(markdownLinks("see https://en.wikipedia.org/wiki/Foo_(bar) for it")).toEqual([
      {
        label: "https://en.wikipedia.org/wiki/Foo_(bar)",
        url: "https://en.wikipedia.org/wiki/Foo_(bar)",
      },
    ]);
    expect(markdownLinks("(https://en.wikipedia.org/wiki/Foo_(bar)).")).toEqual([
      {
        label: "https://en.wikipedia.org/wiki/Foo_(bar)",
        url: "https://en.wikipedia.org/wiki/Foo_(bar)",
      },
    ]);
  });

  test("a labelled link's url is not listed again as a bare one", () => {
    expect(markdownLinks("[x](https://a.b) and https://c.d")).toEqual([
      { label: "x", url: "https://a.b" },
      { label: "https://c.d", url: "https://c.d" },
    ]);
  });
});

describe("openLink", () => {
  test("opens a web link with `open`", () => {
    const runs: string[][] = [];
    openLink("https://x", (cmd) => void runs.push(cmd), undefined, "darwin");
    expect(runs).toEqual([["open", "https://x"]]);
  });

  test("never hands anything else to `open`", () => {
    const runs: string[][] = [];
    openLink("file:///etc/passwd", (cmd) => void runs.push(cmd));
    expect(runs).toEqual([]);
  });

  test("a missing `open` is reported, not thrown", () => {
    const failed: unknown[] = [];
    expect(() =>
      openLink(
        "https://x",
        () => {
          throw new Error("ENOENT");
        },
        (error) => void failed.push(error),
      ),
    ).not.toThrow();
    expect(failed).toHaveLength(1);
  });
});

describe("isOpenable", () => {
  test("only http and https open", () => {
    expect(isOpenable("https://x")).toBe(true);
    expect(isOpenable("http://x")).toBe(true);
    expect(isOpenable("file:///etc/passwd")).toBe(false);
    expect(isOpenable("javascript:alert(1)")).toBe(false);
    expect(isOpenable("not a url")).toBe(false);
  });
});
