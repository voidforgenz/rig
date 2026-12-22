import { describe, expect, test } from "bun:test";
import { createTwoFilesPatch } from "diff";
import {
  bars,
  compilePolicy,
  type Dictionary,
  emptyDictionary,
  type Policy,
  PRESETS,
  redact,
  redactCommand,
  redactLines,
  redactMarkdown,
  redactPatch,
  SWITCHES,
  type Switch,
} from "../../../src/privacy/redact.ts";

// A fake identity: never a developer's real names.
const DICT: Dictionary = {
  home: "/Users/tess",
  username: "tess",
  hostnames: ["tess-mbp.local"],
  gitName: "Tess Ramirez",
  gitEmail: "tess@example.dev",
  projectRoot: "/Users/tess/Projects/acme",
  projectNames: ["acme"],
  branches: ["feat/widget-x", "main", "master", "develop", "trunk"],
  remoteNames: ["acmecorp", "acme"],
  sessionIds: ["0f9e8d7c-1111-2222-3333-444455556666"],
  toolPaths: [
    "Makefile",
    "/Users/tess/Projects/acme/src/app.tsx",
    "/Users/tess/Projects/acme/scripts/Procfile",
  ],
};

function policy(switches: readonly Switch[], dict: Dictionary = DICT): Policy {
  return compilePolicy({ on: true, switches }, dict);
}

const SK = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123";
const GHP = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";

describe("redact: constants", () => {
  test("switches and presets", () => {
    expect(SWITCHES).toEqual(["me", "project", "secrets", "work"]);
    expect(PRESETS.default).toEqual(["me"]);
    expect(PRESETS.strict).toEqual(["me", "project", "secrets", "work"]);
  });

  test("emptyDictionary has empty lists", () => {
    const d = emptyDictionary();
    expect(d.hostnames).toEqual([]);
    expect(d.toolPaths).toEqual([]);
  });
});

describe("bars", () => {
  test("one bar per cell", () => {
    expect(bars("abc")).toBe("███");
    expect(bars("東京")).toBe("████");
  });

  test("newlines and tabs are never barred", () => {
    expect(bars("ab\ncd\te")).toBe("██\n██\t█");
  });
});

describe("redact: off is identity", () => {
  test("off returns the same string", () => {
    const p = compilePolicy({ on: false, switches: ["me"] }, DICT);
    const text = "tess at /Users/tess/x.ts";
    expect(p.active).toBe(false);
    expect(redact(text, p)).toBe(text);
    expect(redactMarkdown(text, p)).toBe(text);
    expect(redactLines(text, p)).toBe(text);
    expect(redactPatch(text, p)).toBe(text);
    expect(redactCommand(text, p)).toBe(text);
  });

  test("on with no switches returns the same string", () => {
    const p = compilePolicy({ on: true, switches: [] }, DICT);
    expect(p.active).toBe(false);
    const text = "tess";
    expect(redact(text, p)).toBe(text);
  });
});

describe("redact: me alone", () => {
  const p = policy(["me"]);
  const cases: Array<[string, string, string]> = [
    [
      "inside the project, folders above the project folder are barred",
      "/Users/tess/Projects/acme/src/app.tsx",
      "~/████████/acme/src/app.tsx",
    ],
    ["the same through ~", "cd ~/Projects/acme && ls", "cd ~/████████/acme && ls"],
    ["the project root itself", "/Users/tess/Projects/acme", "~/████████/acme"],
    ["home itself", "cd /Users/tess", "cd ~"],
    ["outside the project root bars folders", "/Users/tess/other/x.ts", "~/█████/x.ts"],
    ["outside home bars folders", "open /etc/ssh/config now", "open /███/███/config now"],
    ["look-alike home is not home", "/Users/tessx/foo", "/█████/█████/foo"],
    ["username in prose", "tess wrote this", "████ wrote this"],
    ["git name and its words", "by Tess Ramirez, thanks Tess", "by ████████████, thanks ████"],
    ["git email", "mail tess@example.dev today", "mail ████████████████ today"],
    ["hostname full and short", "tess-mbp.local and tess-mbp", "██████████████ and ████████"],
    ["any uuid", "run 123e4567-e89b-12d3-a456-426614174000 done", `run ${"█".repeat(36)} done`],
    ["session id prefix", "tab 0f9e8d7c", "tab ████████"],
    [
      "trailing punctuation is not part of a path",
      "see /Users/tess/other/x.ts.",
      "see ~/█████/x.ts.",
    ],
    ["quoted path", '"/Users/tess/other/x.ts"', '"~/█████/x.ts"'],
    ["backticked path", "`/Users/tess/other/x.ts`", "`~/█████/x.ts`"],
    ["project words untouched", "acme on feat/widget-x", "acme on feat/widget-x"],
    ["username inside a file name", "/tmp/tess-notes.txt", "/███/████-notes.txt"],
    ["folder with a space", "/Users/tess/Client Work/plan.txt", "~/███████████/plan.txt"],
    ["path ends before prose", "/Users/tess/other/x.ts and more", "~/█████/x.ts and more"],
    ["file URL takes the path rule", "file:///Users/tess/other/x.ts", "file://~/█████/x.ts"],
    [
      "file URL with a host",
      "file://localhost/Users/tess/other/x.ts and file://tess-mbp/etc/a",
      "file://localhost~/█████/x.ts and file://████████/███/a",
    ],
    ["single-segment slash token", "use /redact now", "use /redact now"],
  ];
  for (const [name, input, want] of cases) {
    test(name, () => expect(redact(input, p)).toBe(want));
  }
});

describe("redact: project alone", () => {
  const p = policy(["project"]);
  const cases: Array<[string, string, string]> = [
    [
      "project root folders barred",
      "/Users/tess/Projects/acme/src/app.tsx",
      "/█████/████/████████/████/src/app.tsx",
    ],
    ["project name in prose", "Acme reloaded.", "████ reloaded."],
    ["branch name", "on feat/widget-x now", "on █████████████ now"],
    ["default branches exempt", "main master develop trunk", "main master develop trunk"],
    [
      "URL keeps host and shape, owner/repo barred",
      "https://github.com/acmecorp/acme.git",
      "https://github.com/████████/████.git",
    ],
    ["whole words only", "acmes and acme-web", "acmes and ████-web"],
    ["underscore is a boundary", "ACME_API_KEY and acme_web", "████_API_KEY and ████_web"],
    ["me words untouched", "tess", "tess"],
  ];
  for (const [name, input, want] of cases) {
    test(name, () => expect(redact(input, p)).toBe(want));
  }
});

describe("redact: secrets alone", () => {
  const p = policy(["secrets"]);
  const cases: Array<[string, string, string]> = [
    ["anthropic key", `key ${SK}`, `key sk-ant-${"█".repeat(SK.length - 7)}`],
    ["openai key", "sk-abcdefghijklmnopqrstuvwxyz", `sk-${"█".repeat(26)}`],
    ["github token", GHP, `ghp_${"█".repeat(GHP.length - 4)}`],
    ["github pat", "github_pat_11ABCDEFG0123456789_abcdef", `github_pat_${"█".repeat(26)}`],
    ["aws key", "AKIAABCDEFGHIJKLMNOP", `AKIA${"█".repeat(16)}`],
    ["slack token", "xoxb-1234567890-abcdef", `xoxb-${"█".repeat(17)}`],
    ["bearer", "Authorization: Bearer abc.def.ghi123", `Authorization: Bearer ${"█".repeat(14)}`],
    ["jwt", "eyJhbGciOi.eyJzdWIiOi.c2lnbmF0dXJl", `eyJ${"█".repeat(31)}`],
    ["url credentials", "https://bob:hunter2@example.com/x", "https://███:███████@example.com/x"],
    ["url password holding @", "https://bob:p@ss@example.com/x", "https://███:████@example.com/x"],
    ["I4b url credentials with an empty user", "redis://:pw@host:6379", "redis://:██@host:6379"],
    ["I4b empty user in an env line", "REDIS_URL=redis://:pw@host", "REDIS_URL=redis://:██@host"],
    ["I4a line-start password, any length", "password: hunter2", "password: ███████"],
    ["I4a indented token", "  token: abc", "  token: ███"],
    ["I4a secret on a list item", "- secret: x", "- secret: █"],
    ["I4a api_key on a numbered item", "1. api_key: y", "1. api_key: █"],
    ["I4a another *_key name", "stripe_key: abc next", "stripe_key: ███ next"],
    ["I4a a later line of a config", "host: db\npassword: hunter2", "host: db\npassword: ███████"],
    ["I4a a bare key name at line start stays", "key: name", "key: name"],
    ["I4a mid-prose short value stays", "so the token: abc here", "so the token: abc here"],
    ["env assignment", "API_KEY=abc123 next", "API_KEY=██████ next"],
    ["long lowercase colon value", "token: abcdefgh12", "token: ██████████"],
    ["short lowercase colon value stays", "the key: it works", "the key: it works"],
    ["upper-case colon value", "API_KEY: abc", "API_KEY: ███"],
    ["= value runs to whitespace", "PASSWORD=a,b;c d", "PASSWORD=█████ d"],
    [
      "double-quoted value with spaces",
      'PASSWORD="correct horse battery staple"',
      `PASSWORD="${"█".repeat(28)}"`,
    ],
    ["single-quoted value", "secret: 'a b c'", "secret: '█████'"],
    ["backtick-quoted value", "API_KEY=`x y`", "API_KEY=`███`"],
    [
      "unterminated double quote masks to end of line",
      'PASSWORD="hunter2 abc',
      'PASSWORD="███████████',
    ],
    [
      "unterminated single quote stops at the newline",
      "export PASSWORD='abc def\nnext",
      "export PASSWORD='███████\nnext",
    ],
    ["escaped quote inside the value", 'PASSWORD="ab\\"cd ef gh"', `PASSWORD="${"█".repeat(12)}"`],
    ["quoted json secret", '"clientSecret": "s3cr3t"', '"clientSecret": "██████"'],
    ["password assignment", "DB_PASSWORD=pw", "DB_PASSWORD=██"],
    ["comparison is not assignment", "if (key === x)", "if (key === x)"],
    ["secret inside a path", `/tmp/${GHP}/file`, `/tmp/ghp_${"█".repeat(GHP.length - 4)}/file`],
    ["identity untouched", "tess /Users/tess/x.ts", "tess /Users/tess/x.ts"],
  ];
  for (const [name, input, want] of cases) {
    test(name, () => expect(redact(input, p)).toBe(want));
  }

  test("private key block body barred", () => {
    const input = "-----BEGIN RSA PRIVATE KEY-----\nMIIEab\ncd==\n-----END RSA PRIVATE KEY-----";
    expect(redact(input, p)).toBe(
      "-----BEGIN RSA PRIVATE KEY-----\n██████\n████\n-----END RSA PRIVATE KEY-----",
    );
  });

  test("PGP private key block body barred", () => {
    const input =
      "-----BEGIN PGP PRIVATE KEY BLOCK-----\nlQOYBF\n=abc\n-----END PGP PRIVATE KEY BLOCK-----";
    expect(redact(input, p)).toBe(
      "-----BEGIN PGP PRIVATE KEY BLOCK-----\n██████\n████\n-----END PGP PRIVATE KEY BLOCK-----",
    );
  });
});

describe("redact: work alone", () => {
  const p = policy(["work"]);
  const cases: Array<[string, string, string]> = [
    ["relative path keeps separators and extension", "src/ui/app.tsx", "███/██/███.tsx"],
    ["bare file name with known extension", "edit app.test.tsx now", "edit ████████.tsx now"],
    ["trailing punctuation", "see src/a.ts.", "see ███/█.ts."],
    ["backticks kept", "`src/a.ts`", "`███/█.ts`"],
    ["quotes kept", "'a.ts'", "'█.ts'"],
    [".env", "copy .env first", "copy .███ first"],
    ["Makefile from toolPaths", "run the Makefile", "run the ████████"],
    ["absolute path all barred", "/Users/tess/other/x.ts", "/█████/████/█████/█.ts"],
    ["URL path shape kept", "https://example.com/docs/a.md", "https://example.com/docs/a.md"],
    ["prose stays", "Fixed the bug in the parser", "Fixed the bug in the parser"],
    ["identity words untouched", "tess and acme", "tess and acme"],
    ["dates and and/or stay", "on 2026/11/16 and/or 11/16", "on 2026/11/16 and/or 11/16"],
    ["tech names stay", "Node.js, next.js and D3.js", "Node.js, next.js and D3.js"],
    ["no extension is not a path", "see docs/readme", "see docs/readme"],
    ["dot-slash is a path", "run ./scripts/run", "run ./███████/███"],
    ["ends with a toolPaths entry", "scripts/Procfile", "███████/████████"],
    ["single-segment slash token", "use /redact", "use /redact"],
    [
      "single-segment absolute file is masked",
      "/config.json /id_rsa.pub /secrets.env",
      "/██████.json /██████.pub /███████.env",
    ],
    ["toolPaths basename", "edit the Procfile", "edit the ████████"],
  ];
  for (const [name, input, want] of cases) {
    test(name, () => expect(redact(input, p)).toBe(want));
  }
});

describe("redact: combined", () => {
  test("me + project", () => {
    expect(redact("/Users/tess/Projects/acme/src/app.tsx", policy(["me", "project"]))).toBe(
      "~/████████/████/src/app.tsx",
    );
  });

  test("strict", () => {
    const p = policy(PRESETS.strict);
    expect(redact("/Users/tess/Projects/acme/src/app.tsx", p)).toBe("~/████████/████/███/███.tsx");
    expect(redact(`tess pushed feat/widget-x to acme with ${GHP}`, p)).toBe(
      `████ pushed █████████████ to ████ with ghp_${"█".repeat(GHP.length - 4)}`,
    );
  });
});

describe("redact: dictionary edges", () => {
  test("entries shorter than three letters are skipped", () => {
    const d = { ...emptyDictionary(), projectNames: ["ab"] };
    expect(redact("ab cd", policy(["project"], d))).toBe("ab cd");
  });

  test("wide chars give two bars each", () => {
    const d = { ...emptyDictionary(), projectNames: ["東京都"] };
    expect(redact("in 東京都 now", policy(["project"], d))).toBe("in ██████ now");
  });

  test("case-insensitive, longest first", () => {
    const d = { ...emptyDictionary(), projectNames: ["acme", "acme-web"] };
    expect(redact("ACME-WEB", policy(["project"], d))).toBe("████████");
  });
});

const CORPUS = [
  "/Users/tess/Projects/acme/src/app.tsx",
  "/Users/tess/other/x.ts and /Users/tessx/foo",
  "tess pushed feat/widget-x to acme on main",
  `secrets ${SK} ${GHP} API_KEY=abc123 token: xyz`,
  "https://bob:pw@github.com/acmecorp/acme.git",
  "edit src/ui/app.tsx, .env and the Makefile.",
  "run 123e4567-e89b-12d3-a456-426614174000 tab 0f9e8d7c",
  "東京 and Tess Ramirez <tess@example.dev> on tess-mbp.local",
  "~/Projects/acme/README.md",
  "use /redact on 2026/11/16 and/or Node.js",
  "/Users/tess/Client Work/plan.txt",
  "file:///Users/tess/other/x.ts",
  "ACME_API_KEY and acme_web",
  'PASSWORD="correct horse battery staple" API_KEY: abc PASS_KEY=a,b;c',
  "-----BEGIN PGP PRIVATE KEY BLOCK-----\nabc\n-----END PGP PRIVATE KEY BLOCK-----",
  "```ts title=/Users/tess/ClientCo/acme.ts",
  "./scripts/run and the Procfile, scripts/Procfile, docs/readme",
  "token: abcdefgh12 key: it",
  "https://bob:p@ss@example.com/x",
  'PASSWORD="hunter2 abc',
  "export PASSWORD='abc def\nnext",
  'PASSWORD="ab\\"cd ef gh" API_KEY="x\\',
  "/config.json /id_rsa.pub /secrets.env",
  "file://localhost/Users/tess/other/x.ts file://tess-mbp/etc/a",
  "password: hunter2\n  - token: abc\napi_key: y\nkey: name",
  "REDIS_URL=redis://:pw@host:6379/0",
];

const COMBOS: Array<[string, readonly Switch[]]> = [
  ...SWITCHES.map((s): [string, readonly Switch[]] => [s, [s]]),
  ["strict", PRESETS.strict],
  ["me+project", ["me", "project"]],
];

describe("redact: invariants", () => {
  for (const [name, switches] of COMBOS) {
    test(`idempotent and width-preserving (${name})`, () => {
      const p = policy(switches);
      for (const text of CORPUS) {
        const once = redact(text, p);
        expect(redact(once, p)).toBe(once);
        expect(Bun.stringWidth(once)).toBe(Bun.stringWidth(collapseHome(text, switches)));
      }
    });
  }

  test("versions increase on every compile", () => {
    const a = policy(["me"]);
    const b = policy(["me"]);
    expect(b.version).toBeGreaterThan(a.version);
  });

  test("cache invalidates on version bump", () => {
    const text = "hello acme";
    const a = policy(["project"], { ...emptyDictionary(), projectNames: ["acme"] });
    expect(redact(text, a)).toBe("hello ████");
    const b = policy(["project"], { ...emptyDictionary(), projectNames: ["hello"] });
    expect(redact(text, b)).toBe("█████ acme");
  });
});

/** Width is preserved except where `me` collapses the home folder to `~`. */
function collapseHome(text: string, switches: readonly Switch[]): string {
  return switches.includes("me") ? text.replace(/\/Users\/tess(?![\w])/g, "~") : text;
}

describe("redactLines", () => {
  test("keeps indentation and list or heading markers under work", () => {
    const p = policy(["work"]);
    expect(redactLines("# Plan\n  - fix it\n1. ship\n> quote\nplain", p)).toBe(
      "# ████\n  - ██████\n1. ████\n> █████\n█████",
    );
  });

  test("without work falls back to redact", () => {
    expect(redactLines("tess here", policy(["me"]))).toBe("████ here");
  });

  test("idempotent", () => {
    const p = policy(PRESETS.strict);
    const once = redactLines("# Plan\n  - fix tess", p);
    expect(redactLines(once, p)).toBe(once);
  });
});

describe("redactPatch", () => {
  const patch = createTwoFilesPatch("src/app.tsx", "src/app.tsx", "a\nold\n", "a\nnew line\n");

  test("work bars content, keeps markers and hunks, paths through the path rule", () => {
    const out = redactPatch(patch, policy(["work"]));
    const lines = out.split("\n");
    expect(lines).toContain("--- ███/███.tsx");
    expect(lines).toContain("+++ ███/███.tsx");
    expect(lines).toContain("@@ -1,2 +1,2 @@");
    expect(lines).toContain(" █");
    expect(lines).toContain("-███");
    expect(lines).toContain("+████████");
    expect(redactPatch(out, policy(["work"]))).toBe(out);
  });

  test("Index line path masked", () => {
    const out = redactPatch(
      "Index: src/app.tsx\n===\n--- a.ts\n+++ a.ts\n@@ -1 +1 @@\n-x\n+y",
      policy(["work"]),
    );
    expect(out).toBe("Index: ███/███.tsx\n===\n--- █.ts\n+++ █.ts\n@@ -1 +1 @@\n-█\n+█");
  });

  test("a removed line starting with dashes inside a hunk is content", () => {
    const out = redactPatch("--- a.ts\n+++ a.ts\n@@ -1 +1 @@\n--- old\n+++ new", policy(["work"]));
    expect(out).toBe("--- █.ts\n+++ █.ts\n@@ -1 +1 @@\n-██████\n+██████");
  });

  test("/dev/null in headers passes through", () => {
    const out = redactPatch(
      "--- /dev/null\n+++ src/a.ts\n@@ -0,0 +1 @@\n+x",
      policy(PRESETS.strict),
    );
    expect(out).toBe("--- /dev/null\n+++ ███/█.ts\n@@ -0,0 +1 @@\n+█");
  });

  test("without work the whole patch goes through redact", () => {
    expect(redactPatch("+tess was here", policy(["me"]))).toBe("+████ was here");
  });
});

describe("redactMarkdown", () => {
  test("fenced blocks barred per line, fences and label kept", () => {
    const md = "Look at app.tsx:\n```ts\nconst x = 1;\n  y();\n```\nDone, tess.";
    expect(redactMarkdown(md, policy(["work", "me"]))).toBe(
      "Look at ███.tsx:\n```ts\n████████████\n  ████\n```\nDone, ████.",
    );
  });

  test("tilde fences", () => {
    expect(redactMarkdown("~~~\nabc\n~~~", policy(["work"]))).toBe("~~~\n███\n~~~");
  });

  test("unterminated fence bars to the end", () => {
    expect(redactMarkdown("hi\n```js\nfoo()\nbar", policy(["work"]))).toBe("hi\n```js\n█████\n███");
  });

  test("without work code is only redacted", () => {
    expect(redactMarkdown("```\ntess\n```", policy(["me"]))).toBe("```\n████\n```");
  });

  test("fence info string takes the rules", () => {
    const md = "```ts title=/Users/tess/ClientCo/acme.ts\nx\n```";
    expect(redactMarkdown(md, policy(PRESETS.strict))).toBe(
      "```ts title=~/████████/████.ts\n█\n```",
    );
  });

  test("a fence inside a blockquote is barred, markers kept", () => {
    const md = "> Run:\n> ```ts\n> const a = 1;\n>   b()\n> ```\nafter";
    expect(redactMarkdown(md, policy(["work"]))).toBe(
      "> Run:\n> ```ts\n> ████████████\n>   ███\n> ```\nafter",
    );
    expect(redactMarkdown("> > ```\n> > x y\n> > ```", policy(["work"]))).toBe(
      "> > ```\n> > ███\n> > ```",
    );
  });

  test("a fence on a list-marker line is barred, the marker kept", () => {
    const md = "- ```ts\n  const a = 1;\n  ```\nafter";
    expect(redactMarkdown(md, policy(["work"]))).toBe("- ```ts\n  ████████████\n  ```\nafter");
    expect(redactMarkdown("1. ```\n   x y\n   ```", policy(["work"]))).toBe(
      "1. ```\n   ███\n   ```",
    );
    expect(redactMarkdown("* ~~~\n  z\n  ~~~", policy(["work"]))).toBe("* ~~~\n  █\n  ~~~");
  });

  test("inline triple-backtick code on a list item is not a fence", () => {
    const md = "- ```npm i``` installs it\nnext line prose";
    expect(redactMarkdown(md, policy(["work"]))).toBe(md);
    expect(redactMarkdown("```npm i``` installs it\nprose", policy(["work"]))).toBe(
      "```npm i``` installs it\nprose",
    );
  });

  test("a list-marker line inside a fence does not close it", () => {
    expect(redactMarkdown("```\nab\n- ```\ncd\n```\nafter", policy(["work"]))).toBe(
      "```\n██\n█████\n██\n```\nafter",
    );
  });

  test("a quoted fence ends with its blockquote", () => {
    expect(redactMarkdown("> ```\n> code\nplain prose", policy(["work"]))).toBe(
      "> ```\n> ████\nplain prose",
    );
  });

  test("fence label that is a dictionary word is masked", () => {
    expect(redactMarkdown("```acme\nx\n```", policy(["project", "work"]))).toBe("```████\n█\n```");
  });

  test("idempotent", () => {
    const p = policy(PRESETS.strict);
    for (const md of [
      "x src/a.ts\n```\ncode\n```\n",
      "```ts title=/Users/tess/ClientCo/acme.ts\nx\n```",
      "```acme\nx",
      "> ```ts\n> const a = 1;\n>   b()\n> ```\nafter",
      "> ```\n> open\nprose",
      "- ```ts\n  const a = 1;\n  ```\nafter",
      "- ```npm i``` installs it\nnext",
      "```\nab\n- ```\ncd\n```\nafter",
    ]) {
      const once = redactMarkdown(md, p);
      expect(redactMarkdown(once, p)).toBe(once);
    }
  });
});

describe("redactCommand", () => {
  test("first word kept, the rest barred under work", () => {
    expect(redactCommand("git checkout feature-x", policy(["work"]))).toBe(
      "git ████████ █████████",
    );
  });

  test("multi-line keeps newlines", () => {
    expect(redactCommand("cat <<EOF\nhello\nEOF", policy(["work"]))).toBe("cat █████\n█████\n███");
  });

  test("without work plain redact", () => {
    expect(redactCommand("cd /Users/tess/other/dir", policy(["me"]))).toBe("cd ~/█████/dir");
  });

  test("first word goes through redact", () => {
    expect(redactCommand("/Users/tess/bin/tool --flag", policy(["me", "work"]))).toBe(
      "~/███/████ ██████",
    );
  });
});

// The same fake identity on Windows.
const WIN_DICT: Dictionary = {
  ...DICT,
  home: "C:\\Users\\tess",
  projectRoot: "C:\\Users\\tess\\Projects\\acme",
  toolPaths: [
    "Makefile",
    "C:\\Users\\tess\\Projects\\acme\\src\\app.tsx",
    "C:\\Users\\tess\\Projects\\acme\\scripts\\Procfile",
  ],
};

function winPolicy(switches: readonly Switch[], dict: Dictionary = WIN_DICT): Policy {
  return compilePolicy({ on: true, switches }, dict, "win32");
}

describe("redact on Windows: me alone", () => {
  const p = winPolicy(["me"]);
  const cases: Array<[string, string, string]> = [
    [
      "inside the project, folders above the project folder are barred",
      "C:\\Users\\tess\\Projects\\acme\\src\\app.tsx",
      "~\\████████\\acme\\src\\app.tsx",
    ],
    ["forward slashes", "C:/Users/tess/Projects/acme/src/app.tsx", "~/████████/acme/src/app.tsx"],
    ["home matches whatever the case", "c:\\users\\TESS\\other\\x.ts", "~\\█████\\x.ts"],
    ["the same through ~", "cd ~\\Projects\\acme && dir", "cd ~\\████████\\acme && dir"],
    ["the project root itself", "C:\\Users\\tess\\Projects\\acme", "~\\████████\\acme"],
    ["home itself", "cd C:\\Users\\tess", "cd ~"],
    ["outside the project root bars folders", "C:\\Users\\tess\\other\\x.ts", "~\\█████\\x.ts"],
    [
      "outside home bars folders, the drive stays",
      "type C:\\Windows\\System32\\drivers\\etc\\hosts now",
      "type C:\\███████\\████████\\███████\\███\\hosts now",
    ],
    ["another drive", "D:\\work\\client\\plan.txt", "D:\\████\\██████\\plan.txt"],
    ["look-alike home is not home", "C:\\Users\\tessx\\foo", "C:\\█████\\█████\\foo"],
    [
      "a UNC path bars the server and share",
      "\\\\tess-mbp\\share\\notes\\a.md",
      "\\\\████████\\█████\\█████\\a.md",
    ],
    [
      "trailing punctuation is not part of a path",
      "see C:\\Users\\tess\\other\\x.ts.",
      "see ~\\█████\\x.ts.",
    ],
    [
      "a path at the end of a sentence in prose",
      "I saved it to C:\\Users\\tess\\Desktop\\notes.txt, then left.",
      "I saved it to ~\\███████\\notes.txt, then left.",
    ],
    ["quoted path", '"C:\\Users\\tess\\other\\x.ts"', '"~\\█████\\x.ts"'],
    [
      "folders with spaces",
      "C:\\Program Files\\Acme Tools\\bin\\tool.exe",
      "C:\\█████████████\\██████████\\███\\tool.exe",
    ],
    ["mixed separators", "C:\\Users\\tess/other\\x.ts", "~/█████\\x.ts"],
    ["a file URL takes the path rule", "file:///C:/Users/tess/other/x.ts", "file://~/█████/x.ts"],
    ["a file URL outside home keeps its drive", "file:///D:/work/a.txt", "file:///D:/████/a.txt"],
    ["posix paths still mask", "open /etc/ssh/config now", "open /███/███/config now"],
    ["home at the end of a sentence", "it lives in C:\\Users\\tess.", "it lives in ~."],
    ["username inside a file name", "C:\\temp\\tess-notes.txt", "C:\\████\\████-notes.txt"],
    ["single-segment slash token", "use /redact now", "use /redact now"],
  ];
  for (const [name, input, want] of cases) {
    test(name, () => expect(redact(input, p)).toBe(want));
  }
});

describe("redact on Windows: dictionary", () => {
  test("a home with a trailing separator still shortens", () => {
    const p = winPolicy(["me"], { ...WIN_DICT, home: "C:\\Users\\tess\\" });
    expect(redact("C:\\Users\\tess\\other\\x.ts", p)).toBe("~\\█████\\x.ts");
  });

  test("a project root with forward slashes (as git gives it) still counts", () => {
    const p = winPolicy(["me"], { ...WIN_DICT, projectRoot: "C:/Users/tess/Projects/acme" });
    expect(redact("C:\\Users\\tess\\Projects\\acme\\src\\app.tsx", p)).toBe(
      "~\\████████\\acme\\src\\app.tsx",
    );
  });

  test("drive and UNC paths re-mask to themselves", () => {
    for (const switches of [["me"], PRESETS.strict] as const) {
      const p = winPolicy(switches);
      for (const text of ["D:\\work\\client\\plan.txt", "\\\\tess-mbp\\share\\notes\\a.md"]) {
        const once = redact(text, p);
        expect(redact(once, p)).toBe(once);
        expect(Bun.stringWidth(once)).toBe(Bun.stringWidth(text));
      }
    }
  });
});

describe("redact on Windows: project and work", () => {
  test("project root folders barred", () => {
    expect(redact("C:\\Users\\tess\\Projects\\acme\\src\\app.tsx", winPolicy(["project"]))).toBe(
      "C:\\█████\\████\\████████\\████\\src\\app.tsx",
    );
  });

  test("the project folder's name is a word", () => {
    const d = { ...WIN_DICT, projectNames: [], remoteNames: [] };
    expect(redact("acme reloaded", winPolicy(["project"], d))).toBe("████ reloaded");
  });

  const work = winPolicy(["work"]);
  const cases: Array<[string, string, string]> = [
    ["relative path keeps separators and extension", "src\\ui\\app.tsx", "███\\██\\███.tsx"],
    ["dot-backslash is a path", "run .\\scripts\\run", "run .\\███████\\███"],
    ["dot-dot-backslash is a path", "see ..\\docs\\readme", "see ..\\████\\██████"],
    ["ends with a toolPaths entry", "scripts\\Procfile", "███████\\████████"],
    ["toolPaths basename", "edit the Procfile", "edit the ████████"],
    ["absolute path all barred", "C:\\Users\\tess\\other\\x.ts", "C:\\█████\\████\\█████\\█.ts"],
    ["no extension is not a path", "see docs\\readme", "see docs\\readme"],
    ["dates stay", "on 2026/11/16 and/or 11/16", "on 2026/11/16 and/or 11/16"],
  ];
  for (const [name, input, want] of cases) {
    test(name, () => expect(redact(input, work)).toBe(want));
  }

  test("strict", () => {
    expect(redact("C:\\Users\\tess\\Projects\\acme\\src\\app.tsx", winPolicy(PRESETS.strict))).toBe(
      "~\\████████\\████\\███\\███.tsx",
    );
  });
});

describe("redact on Windows: secrets", () => {
  const p = winPolicy(["secrets"]);
  test("a drive letter is not user:password", () => {
    for (const text of [
      "C:\\Users\\tess\\key.pem",
      "copy C:\\a.txt D:\\b.txt",
      "https://host:8080/C:/x",
      "file:///C:/Users/tess/a.txt",
    ]) {
      expect(redact(text, p)).toBe(text);
    }
  });

  test("url credentials still mask", () => {
    expect(redact("https://bob:hunter2@example.com/x", p)).toBe(
      "https://███:███████@example.com/x",
    );
  });
});

describe("redact on Windows: commands and patches", () => {
  test("without work plain redact", () => {
    expect(redactCommand("cd C:\\Users\\tess\\other\\dir", winPolicy(["me"]))).toBe(
      "cd ~\\█████\\dir",
    );
  });

  test("a command's first word goes through redact", () => {
    expect(redactCommand("C:\\Users\\tess\\bin\\tool --flag", winPolicy(["me", "work"]))).toBe(
      "~\\███\\████ ██████",
    );
  });

  test("patch headers take the path rule", () => {
    const out = redactPatch(
      "Index: src\\app.tsx\n===\n--- C:\\Users\\tess\\a.ts\n+++ C:\\Users\\tess\\a.ts\n@@ -1 +1 @@\n-x\n+y",
      winPolicy(["me", "work"]),
    );
    expect(out).toBe("Index: ███\\███.tsx\n===\n--- ~\\█.ts\n+++ ~\\█.ts\n@@ -1 +1 @@\n-█\n+█");
  });
});

/** The posix spelling of a Windows text: drive letters dropped, backslashes to slashes. */
const toPosix = (text: string) => text.replace(/\b[A-Za-z]:(?=[\\/])/g, "").replace(/\\/g, "/");

const WIN_CORPUS = [
  "C:\\Users\\tess\\Projects\\acme\\src\\app.tsx",
  "cd C:\\Users\\tess\\other\\dir && dir",
  "see C:\\Users\\tess\\other\\x.ts.",
  "I saved it to C:\\Users\\tess\\Desktop\\notes.txt, then left.",
  "C:\\Users\\tess\\Client Work\\plan.txt",
  "open C:\\Windows\\System32\\config now",
  "C:\\Users\\tessx\\foo",
  '"C:\\Users\\tess\\other\\x.ts"',
  "~\\Projects\\acme\\README.md",
  "src\\ui\\app.tsx and .\\scripts\\run",
  "edit the Procfile at scripts\\Procfile, docs\\readme",
  "tess pushed feat/widget-x to acme",
  "C:\\Users\\tess\\ClientCo\\acme.ts title",
];

describe("redact on Windows: matches posix", () => {
  for (const [name, switches] of COMBOS) {
    test(`a Windows path masks as its posix twin does (${name})`, () => {
      const win = winPolicy(switches);
      const posix = policy(switches);
      for (const text of WIN_CORPUS) {
        expect(toPosix(redact(text, win))).toBe(redact(toPosix(text), posix));
        // Under `work` a command bars whole words, the drive letter's included.
        if (!switches.includes("work")) {
          expect(toPosix(redactCommand(text, win))).toBe(redactCommand(toPosix(text), posix));
        }
      }
    });

    test(`idempotent and width-preserving on Windows (${name})`, () => {
      const p = winPolicy(switches);
      for (const text of WIN_CORPUS) {
        const once = redact(text, p);
        expect(redact(once, p)).toBe(once);
        const home = switches.includes("me") ? text.replace(/C:\\Users\\tess(?![\w])/g, "~") : text;
        expect(Bun.stringWidth(once)).toBe(Bun.stringWidth(home));
      }
    });
  }
});

// JSON, tool output and stack traces write a Windows path with doubled backslashes.
const ALICE: Dictionary = {
  ...emptyDictionary(),
  home: "C:\\Users\\alice",
  username: "alice",
  gitName: "Alice Chen",
  projectRoot: "C:\\Users\\alice\\bigproj",
  projectNames: ["bigproj"],
};
const NO_WORDS: Dictionary = { ...ALICE, username: undefined, gitName: undefined };
/** The JSON-escaped spelling: every backslash doubled. */
const escaped = (text: string) => text.replace(/\\/g, "\\\\");

describe("redact on Windows: doubled separators", () => {
  const json = escaped('{"file_path":"C:\\Users\\alice\\bigproj\\src\\a.ts"}');
  const cases: Array<[string, readonly Switch[], Dictionary, string, string]> = [
    ["a JSON path under me", ["me"], ALICE, json, escaped('{"file_path":"~\\bigproj\\src\\a.ts"}')],
    [
      "a JSON path under me without name words",
      ["me"],
      NO_WORDS,
      json,
      escaped('{"file_path":"~\\bigproj\\src\\a.ts"}'),
    ],
    [
      "a JSON path under strict",
      PRESETS.strict,
      ALICE,
      json,
      escaped('{"file_path":"~\\███████\\███\\█.ts"}'),
    ],
    [
      "outside home under me",
      ["me"],
      ALICE,
      escaped("C:\\Users\\bob\\clientco\\a.ts"),
      escaped("C:\\█████\\███\\████████\\a.ts"),
    ],
    [
      "outside home under strict",
      PRESETS.strict,
      ALICE,
      escaped("C:\\Users\\bob\\clientco\\a.ts"),
      escaped("C:\\█████\\███\\████████\\█.ts"),
    ],
    [
      "home under project alone stays, as on posix",
      ["project"],
      ALICE,
      escaped("C:\\Users\\alice"),
      escaped("C:\\Users\\alice"),
    ],
    [
      "inside the project under project alone",
      ["project"],
      ALICE,
      escaped("C:\\Users\\alice\\bigproj\\src\\a.ts"),
      escaped("C:\\█████\\█████\\███████\\src\\a.ts"),
    ],
    [
      "a doubled UNC path",
      ["me"],
      ALICE,
      escaped("\\\\tess-mbp\\share\\notes\\a.md"),
      escaped("\\\\████████\\█████\\█████\\a.md"),
    ],
    [
      "single and doubled separators mixed",
      ["me"],
      ALICE,
      "C:\\\\Users\\\\alice\\bigproj/src\\\\x\\a.ts",
      "~\\bigproj/src\\\\x\\a.ts",
    ],
    [
      "a JSON string holding two paths",
      ["me"],
      ALICE,
      escaped('{"a":"C:\\Users\\alice\\x\\a.ts","b":"D:\\work\\client\\b.ts"}'),
      escaped('{"a":"~\\█\\a.ts","b":"D:\\████\\██████\\b.ts"}'),
    ],
    [
      "a relative JSON path under work",
      ["work"],
      ALICE,
      escaped('"src\\ui\\app.tsx"'),
      escaped('"███\\██\\███.tsx"'),
    ],
  ];
  for (const [name, switches, dict, input, want] of cases) {
    test(name, () => expect(redact(input, winPolicy(switches, dict))).toBe(want));
  }

  for (const [name, switches] of COMBOS) {
    test(`an escaped path masks as its single-backslash twin does (${name})`, () => {
      const p = winPolicy(switches);
      for (const text of WIN_CORPUS) {
        expect(redact(escaped(text), p)).toBe(escaped(redact(text, p)));
        const once = redact(escaped(text), p);
        expect(redact(once, p)).toBe(once);
      }
    });
  }
});

// A home folder whose name holds a space (Windows profiles often do).
const JANE: Dictionary = {
  ...emptyDictionary(),
  home: "C:\\Users\\Jane Doe",
  username: "jane",
};
const JANE_POSIX: Dictionary = { ...JANE, home: "/Users/Jane Doe" };

describe("redact: a home folder with a space", () => {
  // [name, platform, dictionary, input, under me, under strict]
  const cases: Array<[string, NodeJS.Platform, Dictionary, string, string, string]> = [
    ["a prompt", "win32", JANE, "PS C:\\Users\\Jane Doe>", "PS ~>", "PS ~>"],
    ["quoted", "win32", JANE, 'cd "C:\\Users\\Jane Doe"', 'cd "~"', 'cd "~"'],
    [
      "a listing header",
      "win32",
      JANE,
      "Directory: C:\\Users\\Jane Doe",
      "Directory: ~",
      "Directory: ~",
    ],
    ["a trailing separator", "win32", JANE, "cd C:\\Users\\Jane Doe\\ now", "cd ~ now", "cd ~ now"],
    ["the end of a sentence", "win32", JANE, "in C:\\Users\\Jane Doe.", "in ~.", "in ~."],
    ["doubled separators", "win32", JANE, "C:\\\\Users\\\\Jane Doe", "~", "~"],
    ["under it", "win32", JANE, "C:\\Users\\Jane Doe\\src\\a.ts", "~\\███\\a.ts", "~\\███\\█.ts"],
    [
      "prose after it stays",
      "win32",
      JANE,
      "C:\\Users\\Jane Doe and more words",
      "~ and more words",
      "~ and more words",
    ],
    [
      "a folder that only starts with it is not home",
      "win32",
      JANE,
      "C:\\Users\\Jane Doethe\\x",
      "C:\\█████\\███████████\\x",
      "C:\\█████\\███████████\\█",
    ],
    ["posix", "darwin", JANE_POSIX, "/Users/Jane Doe", "~", "~"],
    [
      "posix under it",
      "darwin",
      JANE_POSIX,
      "/Users/Jane Doe/src/a.ts",
      "~/███/a.ts",
      "~/███/█.ts",
    ],
    [
      "posix prose after it",
      "darwin",
      JANE_POSIX,
      "cd /Users/Jane Doe && ls",
      "cd ~ && ls",
      "cd ~ && ls",
    ],
  ];
  for (const [name, platform, dict, input, me, strict] of cases) {
    test(`${platform} ${name}`, () => {
      for (const [switches, want] of [
        [["me"], me],
        [PRESETS.strict, strict],
      ] as const) {
        const p = compilePolicy({ on: true, switches }, dict, platform);
        expect(redact(input, p)).toBe(want);
        expect(redact(want, p)).toBe(want);
      }
    });
  }
});

// The profile folder keeps the name the account was made with; the login name can change later.
const ASMITH: Dictionary = { ...emptyDictionary(), home: "C:\\Users\\asmith", username: "alice" };

describe("redact: a profile folder named apart from the login", () => {
  const p = winPolicy(["me"], ASMITH);
  const cases: Array<[string, string, string]> = [
    ["a Git Bash path", "/c/Users/asmith/clients/acme", "/█/█████/██████/███████/acme"],
    ["Git Bash home itself", "cd /c/Users/asmith", "cd /█/█████/██████"],
    ["HOMEPATH", "HOMEPATH=\\Users\\asmith", "HOMEPATH=\\█████\\██████"],
    ["in prose", "asmith and alice signed off", "██████ and █████ signed off"],
    ["home itself still shortens", "cd C:\\Users\\asmith\\x\\a.ts", "cd ~\\█\\a.ts"],
  ];
  for (const [name, input, want] of cases) {
    test(name, () => expect(redact(input, p)).toBe(want));
  }

  test("a profile name shorter than three letters is not a word, as for the username", () => {
    const short = winPolicy(["me"], { ...ASMITH, home: "C:\\Users\\al" });
    expect(redact("al and the dog", short)).toBe("al and the dog");
  });

  test("off under project alone, as the username is", () => {
    expect(redact("asmith", winPolicy(["project"], ASMITH))).toBe("asmith");
  });
});

describe("redact on Windows: a drive with doubled forward slashes", () => {
  const path = "C://Users//alice//clients//acme";
  test("is a path, not a URL", () => {
    expect(redact(path, winPolicy(["me"], ALICE))).toBe("~//███████//acme");
    expect(redact(path, winPolicy(PRESETS.strict, ALICE))).toBe("~//███████//████");
    expect(redact(path, winPolicy(["work"], ALICE))).toBe("C://█████//█████//███████//████");
    expect(redact(`see ${path}.`, winPolicy(["me"], ALICE))).toBe("see ~//███████//acme.");
    expect(redact("D://work//client//b.txt", winPolicy(["me"], ALICE))).toBe(
      "D://████//██████//b.txt",
    );
  });

  test("real URLs stay URLs", () => {
    const p = winPolicy(["me"], ALICE);
    expect(redact("https://example.com/alice/x", p)).toBe("https://example.com/█████/x");
    expect(redact("s3://bucket/key/x and ab://y/z", p)).toBe("s3://bucket/key/x and ab://y/z");
    expect(redact("file:///C:/Users/alice/x/a.ts", p)).toBe("file://~/█/a.ts");
  });

  test("on posix it is not a path", () => {
    const p = policy(["me"], { ...ALICE, home: "/Users/alice", projectRoot: undefined });
    expect(redact(path, p)).toBe("C://Users//█████//clients//acme");
  });
});

// A spaced home whose login is named apart from it: each part of the folder name is a word.
const JDOE: Dictionary = { ...emptyDictionary(), home: "C:\\Users\\Jane Doe", username: "jdoe" };
const JDOE_POSIX: Dictionary = { ...JDOE, home: "/Users/Jane Doe" };

describe("redact: the parts of a spaced home folder name", () => {
  // [name, platform, dictionary, input, under me, under work alone, under strict]
  const cases: Array<[string, NodeJS.Platform, Dictionary, string, string, string, string]> = [
    [
      "a relative path that starts with it",
      "darwin",
      JDOE_POSIX,
      "Jane Doe/clients/acme.ts",
      "████ ███/clients/acme.ts",
      "Jane ███/███████/████.ts",
      "████ ███/███████/████.ts",
    ],
    [
      "the same in prose",
      "darwin",
      JDOE_POSIX,
      "see Jane Doe/clients/plan.md now",
      "see ████ ███/clients/plan.md now",
      "see Jane ███/███████/████.md now",
      "see ████ ███/███████/████.md now",
    ],
    [
      "the same on Windows",
      "win32",
      JDOE,
      "Jane Doe\\clients\\acme.ts",
      "████ ███\\clients\\acme.ts",
      "Jane ███\\███████\\████.ts",
      "████ ███\\███████\\████.ts",
    ],
    [
      "a Git Bash home",
      "win32",
      JDOE,
      "/c/Users/Jane Doe",
      "/█/█████/████ ███",
      "/█/█████/████ Doe",
      "/█/█████/████ ███",
    ],
    [
      "a rootless home",
      "win32",
      JDOE,
      "\\Users\\Jane Doe",
      "\\█████\\████ ███",
      "\\█████\\████ Doe",
      "\\█████\\████ ███",
    ],
    [
      "a home followed by a name character",
      "darwin",
      JDOE_POSIX,
      "/Users/Jane Doe#x",
      "/█████/████ ███#x",
      "/█████/████ Doe#x",
      "/█████/████ ███#x",
    ],
  ];
  for (const [name, platform, dict, input, me, work, strict] of cases) {
    test(`${platform} ${name}`, () => {
      for (const [switches, want] of [
        [["me"], me],
        [["work"], work],
        [PRESETS.strict, strict],
      ] as const) {
        const p = compilePolicy({ on: true, switches }, dict, platform);
        expect(redact(input, p)).toBe(want);
        expect(redact(want, p)).toBe(want);
      }
    });
  }

  test("folders that only start with the home are not home", () => {
    const p = winPolicy(["me"], JDOE);
    expect(redact("C:\\Users\\Jane Doethe", p)).toBe("C:\\█████\\████ Doethe");
    expect(redact("C:\\Users\\Jane Doe.txt", p)).toBe("C:\\█████\\████ ███.txt");
    expect(redact("C:\\Users\\Jane Doe-old", p)).toBe("C:\\█████\\████ ███-old");
  });

  test("a long separator run after the home stays fast", () => {
    const p = winPolicy(["me"], JDOE);
    const text = `C:\\Users\\Jane Doe${"\\".repeat(100_000)}x`;
    const start = performance.now();
    redact(text, p);
    expect(performance.now() - start).toBeLessThan(200);
  });
});
