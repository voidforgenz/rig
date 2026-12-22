/**
 * The local model server (llama-server, `runner/`) and the observer that uses it are macOS-only for
 * now (the pinned server is a Mac build): elsewhere neither starts, downloads or is offered, and
 * where the user would reach them they get one of these notes instead.
 */
export const LOCAL_MODELS_NOTE = "Local models are only available on a Mac for now.";
export const OBSERVER_NOTE = "The observer is only available on a Mac for now.";

export function localModelsAvailable(platform: NodeJS.Platform = process.platform): boolean {
  return platform === "darwin";
}
