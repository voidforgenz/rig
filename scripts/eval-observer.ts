#!/usr/bin/env bun
/**
 * `bun run eval:observer --url http://127.0.0.1:8080 [--key K] --model X [--model Y]... [--holdout] [--check] [--verbose] [--out file.json]`
 *
 * Runs every labelled window in `eval/observer/` through the observer's real path (window builder,
 * request, output checks) against a llama-server, and reports assumption hit / false-alarm
 * rates and the routing confusion matrix, with false "mechanical" counted on its own.
 * `--model` is the request's model name (a preset alias in router mode); `--check` only validates
 * the window files.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { observerRequest } from "../src/observer/observer.ts";
import { parseObserverOutput } from "../src/observer/output.ts";
import { buildWindow } from "../src/observer/window.ts";
import { createLlamaClient } from "../src/runner/client.ts";
import { createEventLog } from "../src/state/event-log.ts";
import {
  EVAL_SESSION,
  type EvalSummary,
  type EvalWindow,
  parseEvalWindow,
  scoreWindow,
  summarise,
  toEvents,
  type WindowScore,
} from "./eval-observer-lib.ts";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const values = (name: string) =>
  args.flatMap((a, i) => (a === name && args[i + 1] ? [args[i + 1] as string] : []));
/** `--holdout` scores the windows the prompt was never tuned against. */
const DIR = join(
  import.meta.dir,
  "..",
  "eval",
  "observer",
  ...(flag("--holdout") ? ["holdout"] : []),
);

const windows: EvalWindow[] = readdirSync(DIR)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => parseEvalWindow(JSON.parse(readFileSync(join(DIR, f), "utf8")), f));
const ids = new Set<string>();
for (const w of windows) {
  if (ids.has(w.id)) throw new Error(`duplicate window id ${w.id}`);
  ids.add(w.id);
}
const mechanical = windows.filter((w) => w.labels.routing === "mechanical").length;
const labelled = windows.reduce((n, w) => n + w.labels.assumptions.length, 0);
const labelledLoops = windows.reduce((n, w) => n + (w.labels.open_loops?.length ?? 0), 0);
console.log(
  `${windows.length} windows: ${mechanical} mechanical, ${windows.length - mechanical} keep; ${labelled} labelled assumptions, ${labelledLoops} labelled open loops`,
);
if (flag("--check")) process.exit(0);

const url = values("--url")[0];
const models = values("--model");
if (!url || models.length === 0) {
  console.error("usage: --url <llama-server url> [--key <api key>] --model <name> (repeatable)");
  process.exit(2);
}
const llama = createLlamaClient({ baseUrl: url, apiKey: values("--key")[0] ?? "" });

const summaries: EvalSummary[] = [];
for (const model of models) {
  const results: Array<WindowScore & { ms: number }> = [];
  for (const w of windows) {
    const log = createEventLog();
    log.appendAll(toEvents(w.steps));
    const window = buildWindow(log.all(), EVAL_SESSION);
    const started = performance.now();
    let output: Parameters<typeof scoreWindow>[1];
    let problem = "";
    try {
      const reply = await llama.chat({
        ...observerRequest(window, model, []),
        timeoutMs: 180_000,
      });
      const parsed = parseObserverOutput(reply, window);
      if (parsed.ok) output = parsed.value;
      else problem = parsed.reason;
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
    }
    const ms = Math.round(performance.now() - started);
    const score = scoreWindow(w, output);
    results.push({ ...score, ms });
    if (flag("--verbose")) {
      const routing =
        score.routing.got === score.routing.expected
          ? ""
          : `  routing ${score.routing.expected}→${score.routing.got}`;
      const loops = output?.openLoops?.join(" | ") ?? "";
      const said = output?.assumptions.map((a) => a.text).join(" | ") ?? "";
      console.log(
        `  ${model} ${w.id}: ${score.hits}/${score.labelled} hit, ${score.falseAlarms} false, loops ${score.loopHits}/${score.loopLabelled} hit ${score.falseLoops} false${routing} ${ms}ms${problem ? `  SKIP ${problem}` : ""}${said ? `\n      said: ${said}` : ""}${loops ? `\n      loops: ${loops}` : ""}`,
      );
    }
  }
  const summary = summarise(model, results);
  summaries.push(summary);
  print(summary);
}

const out = values("--out")[0];
if (out) writeFileSync(out, `${JSON.stringify(summaries, null, 2)}\n`);

function print(s: EvalSummary): void {
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const m = s.routing;
  console.log(
    [
      `\n${s.model}  (${s.windows} windows, ${s.skipped} skipped)`,
      `  assumptions  hit ${pct(s.assumptionHitRate)}  false alarms ${s.falseAlarms} (${s.falseAlarmWindows} clean windows flagged)`,
      `  open loops   hit ${pct(s.loopHitRate)}`,
      `  FALSE LOOPS ${s.falseLoops}`,
      `  routing      expected mechanical → mech ${m.mechanical.mechanical} / keep ${m.mechanical.keep} / skip ${m.mechanical.skipped}`,
      `               expected keep       → mech ${m.keep.mechanical} / keep ${m.keep.keep} / skip ${m.keep.skipped}`,
      `  FALSE MECHANICAL ${s.falseMechanical}`,
      `  latency      p50 ${s.p50Ms} ms  p95 ${s.p95Ms} ms`,
    ].join("\n"),
  );
}
