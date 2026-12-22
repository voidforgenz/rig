/** The side panel: its sections, open or folded, over the score box. */
import type { ScrollBoxRenderable } from "@opentui/core";
import { createEffect, For, type JSX, Show } from "solid-js";
import type { SectionId } from "../../persist/layout.ts";
import { useDisplay } from "../redact-context.ts";
import { UNFOLD_FRAMES } from "../theme/motion.ts";
import { scrollbarStyle } from "../theme/scrollbar.ts";
import { GUTTER, TEXT } from "../theme/spacing.ts";
import { useTheme } from "../theme/theme-context.ts";
import { foldedSections, panelRowId, shownSections, titleId } from "./nav.ts";
import type { PanelProps } from "./props.ts";
import { EmptyState } from "./rows.tsx";
import { Pill, Section } from "./section-frame.tsx";
import { autoFoldedSections, SECTIONS } from "./sections/index.ts";

/**
 * The body's text width: the panel's width less the resize edge and the scrollbar column, the
 * gutter on the right (inside the scrollbar) and the gutter and marker slot on the left, so text
 * starts at `TEXT`. A row with a marker slot of its own (cursor, glyph) takes `inner + MARK`.
 */
const innerOf = (width: number) => width - 1 - TEXT - GUTTER - 1;

/** `foot`: the score box under the sections, while the panel is docked. */
export function Panel(props: PanelProps & { width: number; foot?: JSX.Element }) {
  const t = useTheme();
  const { show } = useDisplay();
  const inner = () => innerOf(props.width);
  /** The alarm behind a title row: set when the section's tone is warn or danger. */
  const alarm = (id: SectionId): "warn" | "danger" | undefined => {
    const tone = SECTIONS[id].tone?.(props);
    return tone === "warn" || tone === "danger" ? tone : undefined;
  };
  /** A section's name: its alarm's colour, else its owner's. */
  const nameFg = (id: SectionId): string => {
    const tone = alarm(id);
    if (tone) return t[tone];
    const { owner } = SECTIONS[id];
    return owner === "rig" ? t.fg : t[owner];
  };
  /** Open sections each take a band; runs of collapsed ones share wrapping pill rows. */
  const groups = (): string[] => {
    const out: string[] = [];
    let pills: SectionId[] = [];
    const flush = () => {
      if (pills.length) out.push(`pills:${pills.join(",")}`);
      pills = [];
    };
    const folded = foldedSections(props.collapsed, autoFoldedSections(props), props.opened ?? []);
    for (const id of shownSections(props.waiting.length > 0)) {
      if (id !== "waiting" && folded.includes(id)) pills.push(id);
      else {
        flush();
        out.push(id);
      }
    }
    flush();
    return out;
  };
  /** Frames since a toggle opened `id`, while it still unfolds. */
  const unfold = (id: SectionId): number | undefined => {
    const at = props.openedAt?.[id];
    const age = at === undefined ? UNFOLD_FRAMES : props.tick - at;
    return props.motion && age >= 0 && age < UNFOLD_FRAMES ? age : undefined;
  };
  /** A section's title row; getters, so a spread keeps each one live. */
  const title = (id: SectionId) => ({
    id,
    name: SECTIONS[id].name,
    get nameFg() {
      return nameFg(id);
    },
    get alarm() {
      return alarm(id);
    },
    get keys() {
      return SECTIONS[id].keys(props, { t, show, inner: inner() });
    },
    get selected() {
      return props.selected === titleId(id);
    },
    onToggle: () => props.onToggle?.(id),
  });
  let scroller: ScrollBoxRenderable | undefined;
  createEffect(() => {
    if (props.selected) scroller?.scrollChildIntoView(panelRowId(props.selected));
  });
  return (
    <box flexDirection="column" flexGrow={1} backgroundColor={t.sunken}>
      <scrollbox
        ref={(r) => {
          scroller = r;
        }}
        verticalScrollbarOptions={scrollbarStyle(t)}
        flexGrow={1}
      >
        <For each={groups()}>
          {(group, i) => {
            if (group.startsWith("pills:")) {
              return (
                <box
                  flexDirection="column"
                  marginBottom={i() < groups().length - 1 ? 1 : 0}
                  flexShrink={0}
                >
                  <For each={group.slice("pills:".length).split(",") as SectionId[]}>
                    {(id) => <Pill {...title(id)} />}
                  </For>
                </box>
              );
            }
            const id = group as SectionId;
            const { Body, empty, quiet } = SECTIONS[id];
            return (
              <Section {...title(id)} unfold={unfold(id)}>
                <Show
                  when={empty === undefined || !quiet(props)}
                  fallback={<EmptyState inner={inner()} caption={empty ?? ""} />}
                >
                  <Body panel={props} inner={inner()} />
                </Show>
              </Section>
            );
          }}
        </For>
      </scrollbox>
      <Show when={props.foot}>
        <box flexShrink={0} paddingX={GUTTER}>
          {props.foot}
        </box>
      </Show>
    </box>
  );
}
