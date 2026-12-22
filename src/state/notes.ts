/** The project notes as read from disk (persist/notes.ts). */
export interface Notes {
  text: string;
  /** The file's mtime; absent when there is no file yet. */
  editedAt?: number;
}
