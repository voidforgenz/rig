/**
 * A small shell splitter for the detectors: enough to find the command word and flags of each
 * simple command, never to run anything. Quoted text is kept out of matching (a
 * quoted `grep "rm -rf"` never flags), but its raw form is kept for SQL client arguments.
 */

export interface Word {
  /** The word with quoted parts replaced by a placeholder, so rules never match inside quotes. */
  bare: string;
  /** The word with quotes removed, for rules that read arguments (SQL text). */
  raw: string;
}

export interface SimpleCommand {
  /** The words after leading env assignments and wrappers like `sudo`. */
  words: Word[];
  /** This command reads the previous one's output (`a | b`). */
  piped: boolean;
}

const QUOTED = "\u0000";
const WRAPPERS = new Set(["sudo", "command", "exec", "time", "nohup", "env", "xargs"]);

export function splitCommands(text: string): SimpleCommand[] {
  const commands: SimpleCommand[] = [];
  let words: Word[] = [];
  let bare = "";
  let raw = "";
  let inWord = false;
  let piped = false;

  const endWord = () => {
    if (inWord) words.push({ bare, raw });
    bare = "";
    raw = "";
    inWord = false;
  };
  const endCommand = (nextPiped: boolean) => {
    endWord();
    const trimmed = strip(words);
    if (trimmed.length > 0) commands.push({ words: trimmed, piped });
    words = [];
    piped = nextPiped;
  };

  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    const next = text[i + 1];
    if (c === "'" || c === '"') {
      const close = text.indexOf(c, i + 1);
      const end = close === -1 ? text.length : close;
      raw += text.slice(i + 1, end);
      bare += QUOTED;
      inWord = true;
      i = end;
    } else if (c === "\\" && next !== undefined) {
      raw += next;
      bare += next;
      inWord = true;
      i++;
    } else if (c === "|" && next === "|") {
      endCommand(false);
      i++;
    } else if (c === "|") {
      endCommand(true);
    } else if (c === "&" || c === ";" || c === "\n" || c === "(" || c === ")" || c === "`") {
      endCommand(false);
    } else if (c === "$" && next === "(") {
      endCommand(false);
      i++;
    } else if (c === " " || c === "\t") {
      endWord();
    } else {
      raw += c;
      bare += c;
      inWord = true;
    }
  }
  endCommand(false);
  return commands;
}

/** Drops leading `FOO=bar` assignments and wrapper commands so `words[0]` is the real command. */
function strip(words: Word[]): Word[] {
  let at = 0;
  while (at < words.length) {
    const w = (words[at] as Word).bare;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w) || WRAPPERS.has(w)) at++;
    else break;
  }
  return words.slice(at);
}
