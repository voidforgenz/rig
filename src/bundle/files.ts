import { join } from "node:path";
import pluginJson from "../../bundled/rig-skills/.claude-plugin/plugin.json" with { type: "file" };
import preferences from "../../bundled/rig-skills/skills/do/references/preferences.md" with {
  type: "file",
};
import questions from "../../bundled/rig-skills/skills/do/references/questions.md" with {
  type: "file",
};
import skillRouting from "../../bundled/rig-skills/skills/do/references/skill-routing.md" with {
  type: "file",
};
import doSkill from "../../bundled/rig-skills/skills/do/SKILL.md" with { type: "file" };

/** The bundled plugin's name, as its folder and plugin.json call it. */
export const BUNDLE_PLUGIN = "rig-skills";

/** The bundle folder in the source tree. */
export const BUNDLE_SOURCE_DIR = join(import.meta.dir, "../../bundled/rig-skills");

/**
 * Every file of the bundled plugin, by posix path relative to the plugin folder. The values are
 * file assets: paths in the source tree, or embedded paths under `/$bunfs/` in a binary. Adding a
 * file to the folder means listing it here; the bundle test fails until you do.
 */
export const BUNDLE_FILES: Readonly<Record<string, string>> = {
  // TypeScript types a real .json import as its parsed content, not the path Bun gives for `type: "file"`.
  ".claude-plugin/plugin.json": pluginJson as unknown as string,
  "skills/do/SKILL.md": doSkill,
  "skills/do/references/preferences.md": preferences,
  "skills/do/references/questions.md": questions,
  "skills/do/references/skill-routing.md": skillRouting,
};
