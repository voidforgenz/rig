import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { createSignal } from "solid-js";
import {
  compilePolicy,
  type Dictionary,
  type RedactState,
  redact,
  redactPatch,
} from "../../../src/privacy/redact.ts";
import { buildDictionary, extendDictionary } from "../../../src/state/redact-dictionary.ts";
import { RedactProvider, useDisplay } from "../../../src/ui/redact-context.ts";

const DICT = buildDictionary({
  home: "/Users/tess",
  username: "tess",
  hostname: "tess-mbp.local",
  cwd: "/Users/tess/code/acme",
  projectRoot: "/Users/tess/code/acme",
  identity: { remotes: [] },
});
const OFF: RedactState = { on: false, switches: ["me"] };
const ON: RedactState = { on: true, switches: ["me"] };
const TEXT = "ask tess about \u001b[31mit\u001b[0m";
const SID = "5f0c1a2e-zebra-session";

function Probe(props: { text: string }) {
  const d = useDisplay();
  return <text>{`[${d.show(props.text)}] ${d.active() ? "active" : "inactive"}`}</text>;
}

async function mount(state: RedactState, dict: Dictionary = DICT, text = TEXT) {
  const [s, setState] = createSignal(state);
  const [d, setDict] = createSignal(dict);
  const setup = await testRender(
    () => (
      <RedactProvider state={s} dictionary={d}>
        <Probe text={text} />
      </RedactProvider>
    ),
    { width: 60, height: 3 },
  );
  const frame = async () => {
    await setup.renderOnce();
    return setup.captureCharFrame();
  };
  return { frame, setState, setDict };
}

describe("useDisplay", () => {
  test("off: sanitised text, unchanged", async () => {
    const { frame } = await mount(OFF);
    expect(await frame()).toContain("[ask tess about it] inactive");
  });

  test("on: masked as the pure core masks it", async () => {
    const { frame } = await mount(ON);
    const masked = redact("ask tess about it", compilePolicy(ON, DICT));
    expect(masked).not.toBe("ask tess about it");
    expect(await frame()).toContain(`[${masked}] active`);
  });

  test("re-renders when the state toggles", async () => {
    const { frame, setState } = await mount(OFF);
    expect(await frame()).toContain("[ask tess about it]");
    setState(ON);
    expect(await frame()).toContain("[ask ████ about it] active");
    setState(OFF);
    expect(await frame()).toContain("[ask tess about it] inactive");
  });

  test("re-renders when the dictionary is extended", async () => {
    const text = `session ${SID} ready`;
    const { frame, setDict } = await mount(ON, DICT, text);
    expect(await frame()).toContain(`[${text}]`);
    setDict(extendDictionary(DICT, { sessionIds: [SID] }));
    expect(await frame()).not.toContain(SID);
  });

  test("off: a growing dictionary re-runs nothing; on, it does", async () => {
    let calls = 0;
    const Counter = () => {
      const d = useDisplay();
      const counted = () => {
        calls++;
        return d.show("plain words");
      };
      return <text>{counted()}</text>;
    };
    const [s, setState] = createSignal(OFF);
    const [dict, setDict] = createSignal(DICT);
    const setup = await testRender(
      () => (
        <RedactProvider state={s} dictionary={dict}>
          <Counter />
        </RedactProvider>
      ),
      { width: 30, height: 1 },
    );
    await setup.renderOnce();
    const before = calls;
    setDict(extendDictionary(dict(), { sessionIds: [SID] }));
    setDict(extendDictionary(dict(), { branches: ["zebra-stripes"] }));
    await setup.renderOnce();
    expect(calls).toBe(before);
    setState(ON);
    const on = calls;
    setDict(extendDictionary(dict(), { branches: ["okapi-trail"] }));
    await setup.renderOnce();
    expect(calls).toBeGreaterThan(on);
  });

  test("outside a provider: inactive, plain sanitise", async () => {
    const setup = await testRender(() => <Probe text={TEXT} />, { width: 60, height: 3 });
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("[ask tess about it] inactive");
    expect(useDisplay().has("me")).toBe(false);
  });

  test("the structural helpers sanitise, then mask", async () => {
    let d: ReturnType<typeof useDisplay> | undefined;
    const Grab = () => {
      d = useDisplay();
      return <text>x</text>;
    };
    const [s] = createSignal<RedactState>({ on: true, switches: ["me", "work"] });
    const [dict] = createSignal(DICT);
    await testRender(
      () => (
        <RedactProvider state={s} dictionary={dict}>
          <Grab />
        </RedactProvider>
      ),
      { width: 10, height: 1 },
    );
    const policy = compilePolicy(s(), DICT);
    expect(d?.state()).toEqual(s());
    expect(d?.has("work")).toBe(true);
    expect(d?.has("secrets")).toBe(false);
    expect(d?.lines("one\n\u001b[1mtwo\u001b[0m")).toBe("███\n███");
    expect(d?.command("git push origin")).toBe("git ████ ██████");
    expect(d?.markdown("```\ncode\n```")).toBe("```\n████\n```");
    const patch = "--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-old\n+new";
    expect(d?.patch(patch)).toBe(redactPatch(patch, policy));
  });
});
