/** The requests that act on a prompt already sent. Apart from `take-back.ts`, which loads the adapter. */

/** Rig's own: take back a prompt Claude Code has not read (`take-back.ts`). */
export const TAKE_BACK_METHOD = "_rig/take_back";
/** The adapter's request that puts a message into the running turn at once (`v1/steering.js`). */
export const STEER_METHOD = "_session/steering";

/** Names a prompt, so that a later take-back can say which one it means. */
export const promptIdMeta = (id: string) => ({ _meta: { rig: { id } } });
