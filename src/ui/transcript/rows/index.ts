/** The row that draws each kind of transcript item. */
import type { JSX } from "solid-js";
import type { Kind, RowProps } from "../row.ts";
import { AgentRow, UserRow } from "./message.tsx";
import { PermissionRow, QuestionRow } from "./request.tsx";
import {
  CompactionRow,
  FailureRow,
  NoticeRow,
  OrphansRow,
  RecapRow,
  UnrecognisedRow,
} from "./system.tsx";
import { ThoughtRow } from "./thought.tsx";
import { ToolRow } from "./tool.tsx";
import { TurnEndRow } from "./turn-end.tsx";

export const ROWS: { [K in Kind]: (props: RowProps<K>) => JSX.Element } = {
  user: UserRow,
  agent: AgentRow,
  thought: ThoughtRow,
  tool: ToolRow,
  permission: PermissionRow,
  question: QuestionRow,
  compaction: CompactionRow,
  turn_end: TurnEndRow,
  unrecognised: UnrecognisedRow,
  notice: NoticeRow,
  recap: RecapRow,
  orphans: OrphansRow,
  failure: FailureRow,
};
