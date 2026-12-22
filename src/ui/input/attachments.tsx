/**
 * Images above the input and in the preview window: a flat title band
 * and a strip of small thumbnails, the first two plus a `+N` card; a click opens the preview.
 */
import type { ImageRenderProtocol } from "@opentui/core";
import { createMemo, For, Show } from "solid-js";
import type { Attachment } from "../../attach/load.ts";
import type { ImageRef } from "../../state/events.ts";
import { clip } from "../../text/format.ts";
import { useDisplay } from "../redact-context.ts";
import { GUTTER, MARK, TEXT } from "../theme/spacing.ts";
import { useTheme } from "../theme/theme-context.ts";

/** The picture inside each tile; the tile adds a one-cell border. */
const THUMB_WIDTH = 24;
const THUMB_HEIGHT = 6;
const TILE_WIDTH = THUMB_WIDTH + 2;
/** Thumbnails shown before the rest collapse into a `+N` card. */
const SHOWN = 2;

/** Tiles in the strip: the shown thumbnails plus the `+N` card when there is one. */
export const stripSlots = (count: number) => Math.min(count, SHOWN) + (count > SHOWN ? 1 : 0);
/** Whether tile `index` is the `+N` card. */
export const isCountCard = (count: number, index: number) => count > SHOWN && index === SHOWN;

export const sizeLabel = (ref: ImageRef) =>
  ref.width > 0 ? `${ref.width}×${ref.height}` : "size unknown";

const bytesOf = (data: string) => new Uint8Array(Buffer.from(data, "base64"));

function Picture(props: {
  data: string;
  width: number | "100%";
  height: number;
  protocol: ImageRenderProtocol;
}) {
  const source = createMemo(() => bytesOf(props.data));
  return (
    <image
      source={source()}
      fit="fit"
      protocol={props.protocol}
      width={props.width}
      height={props.height}
      flexShrink={0}
    />
  );
}

export function AttachmentStrip(props: {
  images: Attachment[];
  protocol: ImageRenderProtocol;
  /** Keyboard focus is on the strip; `selected` is the highlighted tile. */
  focused: boolean;
  selected: number;
  onOpen(index: number): void;
}) {
  const t = useTheme();
  const { show } = useDisplay();
  const rest = () => props.images.length - SHOWN;
  const edge = (i: number) => (props.focused && props.selected === i ? t.accent : t.border);
  return (
    <box flexDirection="column" flexShrink={0} marginBottom={1}>
      <box
        flexDirection="row"
        justifyContent="space-between"
        paddingLeft={TEXT}
        paddingRight={GUTTER}
        backgroundColor={t.raised}
      >
        <text fg={t.muted}>{"IMAGES"}</text>
        <text fg={props.focused ? t.accent : t.subtle}>
          {props.focused
            ? "←→ pick · enter view · x remove · esc back"
            : `${props.images.length} · ↑ select · click to view · ⌫ on empty input removes`}
        </text>
      </box>
      <box flexDirection="row" paddingTop={1} paddingLeft={TEXT} paddingRight={GUTTER} gap={2}>
        <For each={props.images.slice(0, SHOWN)}>
          {(image, i) => (
            <box flexDirection="column" width={TILE_WIDTH} onMouseDown={() => props.onOpen(i())}>
              <box border borderStyle="rounded" borderColor={edge(i())} flexShrink={0}>
                <Picture
                  data={image.data}
                  width={THUMB_WIDTH}
                  height={THUMB_HEIGHT}
                  protocol={props.protocol}
                />
              </box>
              <text fg={t.muted} wrapMode="none" truncate>
                {clip(show(image.name), TILE_WIDTH)}
              </text>
            </box>
          )}
        </For>
        <Show when={rest() > 0}>
          <box
            width={TILE_WIDTH}
            height={THUMB_HEIGHT + 2}
            border
            borderStyle="rounded"
            borderColor={edge(SHOWN)}
            backgroundColor={t.raised}
            justifyContent="center"
            alignItems="center"
            onMouseDown={() => props.onOpen(SHOWN)}
          >
            <text fg={t.muted}>{`+${rest()}`}</text>
          </box>
        </Show>
      </box>
    </box>
  );
}

/** The preview window's body: the image fitted to the space, or why it can't be shown. */
export function PreviewBody(props: {
  image: Attachment | undefined;
  height: number;
  protocol: ImageRenderProtocol;
}) {
  const t = useTheme();
  return (
    <box flexDirection="column" marginBottom={1} paddingLeft={MARK}>
      <Show
        when={props.image}
        fallback={<text fg={t.muted}>{"This image isn't available in this tab."}</text>}
      >
        {(image: () => Attachment) => (
          <Picture
            data={image().data}
            width="100%"
            height={props.height}
            protocol={props.protocol}
          />
        )}
      </Show>
    </box>
  );
}

/** The images under a sent prompt, one chip each; a click opens the preview at that image. */
export function ImageChips(props: { images: ImageRef[]; onOpen?(index: number): void }) {
  const t = useTheme();
  const { show } = useDisplay();
  return (
    <box flexDirection="row" flexWrap="wrap" columnGap={2} paddingLeft={GUTTER}>
      <For each={props.images}>
        {(image, i) => (
          <text fg={t.muted} wrapMode="none" onMouseDown={() => props.onOpen?.(i())}>
            {`▣ ${show(image.name)} · ${sizeLabel(image)}`}
          </text>
        )}
      </For>
    </box>
  );
}
