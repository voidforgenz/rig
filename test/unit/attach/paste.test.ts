import { describe, expect, test } from "bun:test";
import { imagePathsFromPaste, mimeTypeOf } from "../../../src/attach/paste.ts";

const HOME = "/Users/me";
const parse = (text: string) => imagePathsFromPaste(text, HOME);

describe("imagePathsFromPaste", () => {
  test("a dropped macOS screenshot path with escaped spaces", () => {
    expect(
      parse(
        "/var/folders/9f/T/NSIRD_screencaptureui_JuzUWR/Screenshot\\ 2026-11-10\\ at\\ 5.08.41\\ PM.png",
      ),
    ).toEqual([
      "/var/folders/9f/T/NSIRD_screencaptureui_JuzUWR/Screenshot 2026-11-10 at 5.08.41 PM.png",
    ]);
  });

  test("macOS's narrow no-break space before AM/PM stays part of the name", () => {
    expect(
      parse(
        "/var/folders/9f/T/NSIRD_screencaptureui_kTo4cO/Screenshot\\ 2026-11-10\\ at\\ 5.47.37 PM.png",
      ),
    ).toEqual([
      "/var/folders/9f/T/NSIRD_screencaptureui_kTo4cO/Screenshot 2026-11-10 at 5.47.37 PM.png",
    ]);
  });

  test("a no-break space stays part of the name too", () => {
    expect(parse("/a/b c.png")).toEqual(["/a/b c.png"]);
  });

  test("several paths separated by spaces, with surrounding whitespace", () => {
    expect(parse("  /a/one.png /b/two.JPG\n")).toEqual(["/a/one.png", "/b/two.JPG"]);
  });

  test("quoted paths", () => {
    expect(parse(`'/a/my shot.png' "/b/other shot.webp"`)).toEqual([
      "/a/my shot.png",
      "/b/other shot.webp",
    ]);
  });

  test("file URLs are decoded", () => {
    expect(parse("file:///Users/me/Desktop/my%20shot.gif")).toEqual([
      "/Users/me/Desktop/my shot.gif",
    ]);
  });

  test("a home-relative path is expanded", () => {
    expect(parse("~/Desktop/a.jpeg")).toEqual(["/Users/me/Desktop/a.jpeg"]);
  });

  test("escaped parentheses and other characters", () => {
    expect(parse("/a/shot\\ \\(1\\).png")).toEqual(["/a/shot (1).png"]);
  });

  test("text that is not only image paths stays text", () => {
    expect(parse("look at /a/one.png please")).toBeUndefined();
    expect(parse("/a/one.png /b/notes.txt")).toBeUndefined();
    expect(parse("relative/one.png")).toBeUndefined();
    expect(parse("hello")).toBeUndefined();
    expect(parse("   ")).toBeUndefined();
    expect(parse("/a/one.png.txt")).toBeUndefined();
  });

  test("an unclosed quote stays text", () => {
    expect(parse("'/a/one.png")).toBeUndefined();
  });
});

describe("mimeTypeOf", () => {
  test("by extension, case-insensitive", () => {
    expect(mimeTypeOf("/a/b.PNG")).toBe("image/png");
    expect(mimeTypeOf("/a/b.jpg")).toBe("image/jpeg");
    expect(mimeTypeOf("/a/b.jpeg")).toBe("image/jpeg");
    expect(mimeTypeOf("/a/b.gif")).toBe("image/gif");
    expect(mimeTypeOf("/a/b.webp")).toBe("image/webp");
    expect(mimeTypeOf("/a/b.txt")).toBeUndefined();
  });
});

describe("imagePathsFromPaste on Windows", () => {
  const WIN_HOME = "C:\\Users\\me";
  const win = (text: string) => imagePathsFromPaste(text, WIN_HOME, "win32");

  test.each([
    [
      "a plain drive path",
      "C:\\Users\\me\\Pictures\\shot.png",
      ["C:\\Users\\me\\Pictures\\shot.png"],
    ],
    ["a lower-case drive", "c:\\users\\me\\a.PNG", ["c:\\users\\me\\a.PNG"]],
    ["forward slashes become backslashes", "C:/Users/me/a.png", ["C:\\Users\\me\\a.png"]],
    ["mixed separators", "C:\\Users/me\\a.png", ["C:\\Users\\me\\a.png"]],
    [
      "a double-quoted path with spaces",
      '"C:\\Users\\me\\My Pictures\\shot one.png"',
      ["C:\\Users\\me\\My Pictures\\shot one.png"],
    ],
    [
      "several paths, quoted and plain, with a trailing newline",
      '"C:\\a b\\one.png" D:\\c\\two.jpg\r\n',
      ["C:\\a b\\one.png", "D:\\c\\two.jpg"],
    ],
    ["an apostrophe is part of the name", "C:\\x\\it's.png", ["C:\\x\\it's.png"]],
    ["a UNC path", "\\\\server\\share\\shot.png", ["\\\\server\\share\\shot.png"]],
    [
      "a file URL with a drive",
      "file:///C:/Users/me/My%20Pictures/a.gif",
      ["C:\\Users\\me\\My Pictures\\a.gif"],
    ],
    ["a file URL with a host", "file://server/share/a.png", ["\\\\server\\share\\a.png"]],
    [
      "a home-relative path with a backslash",
      "~\\Desktop\\a.jpeg",
      ["C:\\Users\\me\\Desktop\\a.jpeg"],
    ],
    ["a home-relative path with a slash", "~/Desktop/a.jpeg", ["C:\\Users\\me\\Desktop\\a.jpeg"]],
  ])("%s", (_name, text, want) => {
    expect(win(text)).toEqual(want);
  });

  test("text that is not only image paths stays text", () => {
    expect(win("look at C:\\a\\one.png please")).toBeUndefined();
    expect(win("C:\\a\\one.png C:\\b\\notes.txt")).toBeUndefined();
    expect(win("relative\\one.png")).toBeUndefined();
    expect(win("C:one.png")).toBeUndefined();
    expect(win('"C:\\a\\one.png')).toBeUndefined();
    expect(win("C:\\a\\one.png.txt")).toBeUndefined();
  });

  test("on posix a backslash still escapes", () => {
    expect(imagePathsFromPaste("C:\\Users\\me\\a.png", HOME, "darwin")).toBeUndefined();
    expect(imagePathsFromPaste("/a/shot\\ 1.png", HOME, "darwin")).toEqual(["/a/shot 1.png"]);
  });
});
