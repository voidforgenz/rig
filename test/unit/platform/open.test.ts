import { describe, expect, test } from "bun:test";
import { openCommand } from "../../../src/platform/open.ts";
import { openLink } from "../../../src/ui/transcript/links.ts";

/** Characters a shell or a command-line parser would act on. */
const AWKWARD = "https://example.com/a%20b/c?q=a&b=c,d^e%PATH%#frag";

describe("openCommand", () => {
  test("darwin: open with the URL", () => {
    expect(openCommand("https://x", "darwin")).toEqual(["open", "https://x"]);
  });

  test("win32: rundll32's FileProtocolHandler, no shell, the URL one argument and unchanged", () => {
    expect(openCommand(AWKWARD, "win32")).toEqual([
      "rundll32",
      "url.dll,FileProtocolHandler",
      AWKWARD,
    ]);
  });
});

describe("openCommand on linux", () => {
  test("xdg-open with the URL as WHATWG serialises it", () => {
    expect(openCommand(AWKWARD, "linux")).toEqual(["xdg-open", AWKWARD]);
    expect(openCommand('https://x/a"b c', "linux")).toEqual(["xdg-open", "https://x/a%22b%20c"]);
  });

  test("dropped: anything that isn't a web link or won't parse", () => {
    expect(openCommand("file:///etc/passwd", "linux")).toBeUndefined();
    expect(openCommand("--help", "linux")).toBeUndefined();
    expect(openCommand("https://[::1/", "linux")).toBeUndefined();
  });
});

describe("openCommand on win32: the URL as WHATWG serialises it", () => {
  const handed = (url: string) => openCommand(url, "win32")?.[2];

  test("quotes, spaces and angle brackets are percent-encoded wherever they are", () => {
    expect(handed('https://x/a"b')).toBe("https://x/a%22b");
    expect(handed('https://x/?q=a"b')).toBe("https://x/?q=a%22b");
    expect(handed('https://x/#a"b')).toBe("https://x/#a%22b");
    expect(handed('https://user"@x/')).toBe("https://user%22@x/");
    expect(handed("https://x/a<b>c")).toBe("https://x/a%3Cb%3Ec");
    expect(handed("https://x/?q=<b>")).toBe("https://x/?q=%3Cb%3E");
  });

  test("&, ^, |, % and a backslash mid-query pass as they are", () => {
    expect(handed("https://x/?a=1&b=2")).toBe("https://x/?a=1&b=2");
    expect(handed("https://x/?q=a^b|c")).toBe("https://x/?q=a^b|c");
    expect(handed("https://x/?q=%PATH%")).toBe("https://x/?q=%PATH%");
    expect(handed("https://x/?q=a\\b")).toBe("https://x/?q=a\\b");
  });

  test("a backslash in the path becomes a slash, so a trailing one there is gone", () => {
    expect(handed("https://x/a\\b")).toBe("https://x/a/b");
    expect(handed("https://x/a\\")).toBe("https://x/a/");
  });

  test("dropped: a trailing backslash it keeps, a quote it keeps, or a URL it can't parse", () => {
    expect(openCommand("https://x/?q=a\\", "win32")).toBeUndefined();
    expect(openCommand("https://x/#a\\", "win32")).toBeUndefined();
    expect(openCommand('https://x"/', "win32")).toBeUndefined();
    expect(openCommand("https://[::1/", "win32")).toBeUndefined();
  });

  test("darwin keeps the original string", () => {
    expect(openCommand('https://x/a"b', "darwin")).toEqual(["open", 'https://x/a"b']);
  });
});

describe("openLink on win32", () => {
  test("a URL with a quote reaches rundll32 percent-encoded", () => {
    const runs: string[][] = [];
    openLink('https://x/a"b', (cmd) => void runs.push(cmd), undefined, "win32");
    expect(runs).toEqual([["rundll32", "url.dll,FileProtocolHandler", "https://x/a%22b"]]);
  });

  test("a URL it can't hand over safely is dropped like any unopenable link", () => {
    const runs: string[][] = [];
    const failed: unknown[] = [];
    for (const url of ["https://x/?q=a\\", 'https://x"/', "https://[::1/"]) {
      openLink(
        url,
        (cmd) => void runs.push(cmd),
        (e) => void failed.push(e),
        "win32",
      );
    }
    expect(runs).toEqual([]);
    expect(failed).toEqual([]);
  });

  test("hands the URL to rundll32 as its own argument", () => {
    const runs: string[][] = [];
    openLink(AWKWARD, (cmd) => void runs.push(cmd), undefined, "win32");
    expect(runs).toEqual([["rundll32", "url.dll,FileProtocolHandler", AWKWARD]]);
  });

  test("anything but a web link is still dropped", () => {
    const runs: string[][] = [];
    openLink(
      "file:///C:/Windows/System32/calc.exe",
      (cmd) => void runs.push(cmd),
      undefined,
      "win32",
    );
    openLink("https://x y", (cmd) => void runs.push(cmd), undefined, "win32");
    expect(runs).toEqual([]);
  });
});
