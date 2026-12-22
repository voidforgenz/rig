/** The side session that answers `/usage` and `/context`, apart from the user's own sessions. */
import { join } from "node:path";
import type { Launch } from "../acp/client.ts";
import { createForkStore } from "../persist/context-forks.ts";
import { type ContextProbe, createContextProbe } from "../session/context-probe.ts";
import { createSideAdapter, type SideAdapter } from "../session/side-adapter.ts";
import { createUsageProbe, type UsageProbe } from "../session/usage-probe.ts";

/**
 * The probes' one shutdown entry: the context probe removes its fork first (bounded, 3 s), then the
 * side adapter stops, inside the shutdown's 4 s deadline.
 */
export const probesShutdown = (
  context: Pick<ContextProbe, "close">,
  side: Pick<SideAdapter, "close">,
) => ({
  shutdown: async () => {
    await context.close();
    await side.close();
  },
});

export interface Probes {
  usage: UsageProbe;
  context: ContextProbe;
  shutdown(): Promise<void>;
}

/**
 * One side adapter per window serves both. Its own cwd keeps its home session out of this project's
 * /resume list.
 */
export function createProbes(opts: {
  home: string;
  /** The Claude profile's launcher for an adapter in `cwd`. */
  launch(cwd: string): Launch;
  warn(message: string): void;
}): Probes {
  const { home, warn } = opts;
  const cwd = join(home, "usage-probe");
  const side = createSideAdapter({ launch: opts.launch(cwd), cwd, report: warn });
  const usage = createUsageProbe({ side, report: warn });
  const context = createContextProbe({
    side,
    report: warn,
    forks: createForkStore({
      root: home,
      pid: process.pid,
      startedAt: Date.now(),
      onError: warn,
    }),
  });
  return { usage, context, ...probesShutdown(context, side) };
}
