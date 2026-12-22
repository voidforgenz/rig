import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createNotesWatch,
  NOTES_CAP,
  notesInstruction,
  notesPath,
  projectSlug,
  readNotes,
  saveNotes,
} from "../../../src/persist/notes.ts";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
});

const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "rig-notes-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test("projectSlug turns every non-alphanumeric into a dash, like ~/.claude/projects", () => {
  expect(projectSlug("/Users/tess/Projects/acme/site")).toBe("-Users-tess-Projects-acme-site");
  expect(projectSlug("/tmp/my_app.v2")).toBe("-tmp-my-app-v2");
});

test("notesPath is notes.md in the project's .rig folder", () => {
  expect(notesPath("/a/b")).toBe("/a/b/.rig/notes.md");
});

describe("readNotes", () => {
  test("a missing file is empty notes with no edit time", () => {
    expect(readNotes(join(tempDir(), "nope", "notes.md"))).toEqual({ text: "" });
  });

  test("returns the text and when it was last edited", () => {
    const path = join(tempDir(), "notes.md");
    writeFileSync(path, "# Now\n- a\n");
    const notes = readNotes(path);
    expect(notes.text).toBe("# Now\n- a\n");
    expect(notes.editedAt).toBeGreaterThan(0);
  });
});

describe("saveNotes", () => {
  test("creates the folder, round-trips the text and leaves no temp file", () => {
    const dir = join(tempDir(), "projects", "-a");
    const path = join(dir, "notes.md");
    const saved = saveNotes(path, "where things stand\n");
    expect(readNotes(path)).toEqual(saved);
    expect(saved.text).toBe("where things stand\n");
    expect(readdirSync(dir)).toEqual(["notes.md"]);
  });

  test("overwrites what was there", () => {
    const path = join(tempDir(), "notes.md");
    saveNotes(path, "old");
    saveNotes(path, "new");
    expect(readNotes(path).text).toBe("new");
  });
});

describe("notesInstruction", () => {
  test("gives the path, when to update, and the current notes", () => {
    const text = notesInstruction("/h/notes.md", "- shipped APP-105\n");
    expect(text).toContain("/h/notes.md");
    expect(text).toContain("When you finish or pause a piece of work, or when asked");
    expect(text).toContain("- shipped APP-105");
  });

  test("empty notes still give the path and say there are none yet", () => {
    const text = notesInstruction("/h/notes.md", "  \n");
    expect(text).toContain("/h/notes.md");
    expect(text).toContain("The file is empty.");
  });

  test("never points Claude at open-loops.md", () => {
    for (const notes of ["", "- shipped APP-105\n"]) {
      expect(notesInstruction("/r/.rig/notes.md", notes)).not.toContain("open-loops");
    }
  });

  test("notes over the cap are cut, with a line to read the full file", () => {
    const text = notesInstruction("/h/notes.md", `${"a".repeat(NOTES_CAP)}TAIL`);
    expect(text).not.toContain("TAIL");
    expect(text).toContain(`Cut at ${NOTES_CAP} characters; read the full file.`);
  });
});

describe("createNotesWatch", () => {
  /** A stand-in for fs.watch on the folder: the test fires its events by hand. */
  const fakeWatch = () => {
    const fake = {
      dir: "",
      closed: false,
      fire: (_file: string) => {},
      watch: (dir: string, listener: (file: string | null) => void) => {
        fake.dir = dir;
        fake.fire = listener;
        return {
          close: () => {
            fake.closed = true;
          },
        };
      },
    };
    return fake;
  };

  test("watches the notes folder, creating it, and reports a change to notes.md", async () => {
    const dir = join(tempDir(), "projects", "-a");
    const path = join(dir, "notes.md");
    const fake = fakeWatch();
    const seen: string[] = [];
    const w = createNotesWatch({
      path,
      onChange: (n) => seen.push(n.text),
      intervalMs: 0,
      debounceMs: 5,
      watch: fake.watch,
    });
    cleanups.push(w.stop);
    expect(existsSync(dir)).toBe(true);
    expect(fake.dir).toBe(dir);
    writeFileSync(path, "one");
    fake.fire("notes.md");
    await Bun.sleep(20);
    expect(seen).toEqual(["one"]);
  });

  test("ignores other files in the folder", async () => {
    const path = join(tempDir(), "notes.md");
    const fake = fakeWatch();
    const seen: string[] = [];
    const w = createNotesWatch({
      path,
      onChange: (n) => seen.push(n.text),
      intervalMs: 0,
      debounceMs: 5,
      watch: fake.watch,
    });
    cleanups.push(w.stop);
    writeFileSync(path, "one");
    fake.fire("other.md");
    await Bun.sleep(20);
    expect(seen).toEqual([]);
  });

  test("a burst of events is one read, and an unchanged file reports nothing", async () => {
    const path = join(tempDir(), "notes.md");
    const fake = fakeWatch();
    const seen: string[] = [];
    let reads = 0;
    const w = createNotesWatch({
      path,
      onChange: (n) => seen.push(n.text),
      intervalMs: 0,
      debounceMs: 5,
      watch: fake.watch,
      read: (p) => {
        reads++;
        return readNotes(p);
      },
    });
    cleanups.push(w.stop);
    writeFileSync(path, "one");
    fake.fire("notes.md");
    fake.fire("notes.md");
    fake.fire(null as unknown as string);
    await Bun.sleep(20);
    fake.fire("notes.md");
    await Bun.sleep(20);
    expect(seen).toEqual(["one"]);
    // The baseline read at start, one for the burst, one for the last event.
    expect(reads).toBe(3);
  });

  test("the poll catches a change the watcher missed", async () => {
    const path = join(tempDir(), "notes.md");
    const seen: string[] = [];
    const w = createNotesWatch({
      path,
      onChange: (n) => seen.push(n.text),
      intervalMs: 10,
      watch: fakeWatch().watch,
    });
    cleanups.push(w.stop);
    writeFileSync(path, "polled");
    await Bun.sleep(40);
    expect(seen).toEqual(["polled"]);
  });

  test("a watcher that can't start falls back to the poll and reports why", async () => {
    const path = join(tempDir(), "notes.md");
    const errors: string[] = [];
    const seen: string[] = [];
    const w = createNotesWatch({
      path,
      onChange: (n) => seen.push(n.text),
      onError: (m) => errors.push(m),
      intervalMs: 10,
      watch: () => {
        throw new Error("EMFILE");
      },
    });
    cleanups.push(w.stop);
    writeFileSync(path, "still seen");
    await Bun.sleep(40);
    expect(errors[0]).toContain("EMFILE");
    expect(seen).toEqual(["still seen"]);
  });

  test("the real watcher sees two atomic saves in a row (rename over the file)", async () => {
    const path = join(tempDir(), "projects", "-a", "notes.md");
    const seen: string[] = [];
    const w = createNotesWatch({
      path,
      onChange: (n) => seen.push(n.text),
      intervalMs: 0,
      debounceMs: 5,
    });
    cleanups.push(w.stop);
    const waitFor = async (text: string) => {
      // Up to 5 s: a busy machine can hold a file event back.
      for (let i = 0; i < 500 && !seen.includes(text); i++) await Bun.sleep(10);
    };
    saveNotes(path, "first");
    await waitFor("first");
    saveNotes(path, "second");
    await waitFor("second");
    expect(seen).toEqual(["first", "second"]);
  });

  test("stop closes the watcher and ends the poll", async () => {
    const path = join(tempDir(), "notes.md");
    const fake = fakeWatch();
    const seen: string[] = [];
    const w = createNotesWatch({
      path,
      onChange: (n) => seen.push(n.text),
      intervalMs: 10,
      watch: fake.watch,
    });
    w.stop();
    expect(fake.closed).toBe(true);
    writeFileSync(path, "late");
    await Bun.sleep(40);
    expect(seen).toEqual([]);
  });
});
