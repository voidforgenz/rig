import { addDefaultParsers, getTreeSitterClient } from "@opentui/core";
import bashQueries from "tree-sitter-bash/queries/highlights.scm" with { type: "file" };
import bashWasm from "tree-sitter-bash/tree-sitter-bash.wasm" with { type: "file" };
import cssQueries from "tree-sitter-css/queries/highlights.scm" with { type: "file" };
import cssWasm from "tree-sitter-css/tree-sitter-css.wasm" with { type: "file" };
import goQueries from "tree-sitter-go/queries/highlights.scm" with { type: "file" };
import goWasm from "tree-sitter-go/tree-sitter-go.wasm" with { type: "file" };
import htmlQueries from "tree-sitter-html/queries/highlights.scm" with { type: "file" };
import htmlWasm from "tree-sitter-html/tree-sitter-html.wasm" with { type: "file" };
import jsonQueries from "tree-sitter-json/queries/highlights.scm" with { type: "file" };
import jsonWasm from "tree-sitter-json/tree-sitter-json.wasm" with { type: "file" };
import pythonQueries from "tree-sitter-python/queries/highlights.scm" with { type: "file" };
import pythonWasm from "tree-sitter-python/tree-sitter-python.wasm" with { type: "file" };
import rustQueries from "tree-sitter-rust/queries/highlights.scm" with { type: "file" };
import rustWasm from "tree-sitter-rust/tree-sitter-rust.wasm" with { type: "file" };

/**
 * Grammars beyond OpenTUI's bundled JS/TS/TSX/Zig/Markdown, so code in the thread is coloured. Each
 * official package ships its prebuilt grammar and highlight queries; versions are pinned in
 * package.json.
 *
 * The files are imported as file assets: from source the paths are in node_modules, in a binary
 * they are embedded and the paths are under `/$bunfs/` (`B:\~BUN\` on Windows). OpenTUI reads them
 * in its parser worker, a thread of this process, which can read embedded files (a child process
 * could not). OpenTUI embeds its own grammars the same way.
 */
export const GRAMMARS: ReadonlyArray<{
  filetype: string;
  aliases?: string[];
  wasm: string;
  highlights: string;
}> = [
  { filetype: "python", wasm: pythonWasm, highlights: pythonQueries },
  { filetype: "bash", aliases: ["shell"], wasm: bashWasm, highlights: bashQueries },
  { filetype: "json", wasm: jsonWasm, highlights: jsonQueries },
  { filetype: "rust", wasm: rustWasm, highlights: rustQueries },
  { filetype: "go", aliases: ["golang"], wasm: goWasm, highlights: goQueries },
  { filetype: "css", wasm: cssWasm, highlights: cssQueries },
  { filetype: "html", wasm: htmlWasm, highlights: htmlQueries },
];

/** The grammars as OpenTUI parser entries. */
export function grammarParsers() {
  return GRAMMARS.map((g) => ({
    filetype: g.filetype,
    ...(g.aliases ? { aliases: g.aliases } : {}),
    wasm: g.wasm,
    queries: { highlights: [g.highlights] },
  }));
}

/**
 * Registers the grammars with OpenTUI; each loads the first time its language appears. Defaults
 * only reach a highlighter that starts later, so one already running gets them directly.
 */
export function registerGrammars(): void {
  const parsers = grammarParsers();
  addDefaultParsers(parsers);
  const client = getTreeSitterClient();
  if (client.isInitialized()) for (const p of parsers) client.addFiletypeParser(p);
}
