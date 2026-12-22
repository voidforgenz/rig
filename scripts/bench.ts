/**
 * Bench against Rig's performance budgets. Runs the real App on OpenTUI's test
 * renderer, which understates real terminal cost, so these are lower bounds: check the
 * feel in tmux too.
 *
 *   bun run bench
 */
import type { ScrollBoxRenderable } from "@opentui/core";
import { mountBench } from "./bench-app.tsx";

interface Result {
  name: string;
  value: string;
  budget: string;
  ok: boolean;
}

const results: Result[] = [];
const record = (name: string, value: string, budget: string, ok: boolean) =>
  results.push({ name, value, budget, ok });

function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? 0;
}

const ms = (n: number) => `${n.toFixed(2)} ms`;

// 1. Keystroke echo and frame time while the agent streams ~500 chunks/s.
{
  const bench = await mountBench({ items: 0 });
  const streamMs = 3000;
  let chunks = 0;
  const stream = setInterval(() => {
    bench.log.append({
      type: "message_chunk",
      sessionId: bench.sid,
      role: "agent",
      messageId: "stream",
      text: `token ${chunks++} `,
    });
  }, 2);
  const echo: number[] = [];
  const frames: number[] = [];
  const started = performance.now();
  const rendersBefore = bench.view.renders();
  while (performance.now() - started < streamMs) {
    const t0 = performance.now();
    bench.setup.mockInput.pressKey("x");
    await bench.setup.renderOnce();
    echo.push(performance.now() - t0);
    const f0 = performance.now();
    await bench.setup.renderOnce();
    frames.push(performance.now() - f0);
    await Bun.sleep(16);
  }
  clearInterval(stream);
  const elapsed = performance.now() - started;
  const renders = bench.view.renders() - rendersBefore;
  const maxRenders = Math.ceil(elapsed / 33) + 1;
  record(
    "keystroke echo p95 (streaming)",
    ms(percentile(echo, 95)),
    "≤ 16 ms",
    percentile(echo, 95) <= 16,
  );
  record(
    "frame p95 (streaming)",
    ms(percentile(frames, 95)),
    "≤ 33 ms",
    percentile(frames, 95) <= 33,
  );
  record(
    "state pushes per frame",
    `${renders} pushes / ${chunks} chunks in ${Math.round(elapsed)} ms`,
    `≤ ${maxRenders} (1 per 33 ms)`,
    renders <= maxRenders,
  );
  await bench.dispose();
}

// 2. A 5,000-item transcript scrolls inside the frame budget.
{
  const before = process.memoryUsage().rss;
  const bench = await mountBench({ items: 5000 });
  const rss = process.memoryUsage().rss - before;
  const box = bench.setup.renderer.root.findDescendantById("transcript") as ScrollBoxRenderable;
  const frames: number[] = [];
  for (let i = 0; i < 200; i++) {
    box.scrollBy(i < 100 ? -20 : 20);
    const t0 = performance.now();
    await bench.setup.renderOnce();
    frames.push(performance.now() - t0);
  }
  record(
    "scroll frame p95 (5,000 items)",
    ms(percentile(frames, 95)),
    "≤ 33 ms",
    percentile(frames, 95) <= 33,
  );
  record("rss for a 5,000-item tab", `${(rss / 1024 / 1024).toFixed(1)} MB`, "reported only", true);
  await bench.dispose();
}

// 3. A background tab reduces events but never renders.
{
  const bench = await mountBench({ items: 0, active: false });
  for (let i = 0; i < 1000; i++) {
    bench.log.append({ type: "usage", sessionId: bench.sid, used: i, size: 1000 });
  }
  await Bun.sleep(50);
  record("background tab pushes", String(bench.view.renders()), "0", bench.view.renders() === 0);
  await bench.dispose();
}

const width = Math.max(...results.map((r) => r.name.length));
for (const r of results) {
  console.log(
    `${r.ok ? "ok  " : "FAIL"} ${r.name.padEnd(width)}  ${r.value}  (budget ${r.budget})`,
  );
}
process.exit(results.every((r) => r.ok) ? 0 : 1);
