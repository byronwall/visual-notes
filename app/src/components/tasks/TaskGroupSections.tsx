import { Index, Show } from "solid-js";
import { css } from "styled-system/css";
import type { TaskGroup } from "./taskGroups";
import { TaskTree } from "./TaskTree";

type Props = {
  groups: TaskGroup[];
};

const headingClass = css({
  display: "flex",
  alignItems: "baseline",
  gap: "2",
  h: "8",
  pt: "2",
  pl: "2",
  fontSize: "xs",
  fontWeight: "medium",
  color: "fg.subtle",
  textTransform: "uppercase",
  letterSpacing: "wider",
  "&:first-child": { pt: "0", h: "6" },
});

const countClass = css({
  fontVariantNumeric: "tabular-nums",
  fontWeight: "normal",
});

const quietClass = css({
  pl: "2",
  py: "1",
  fontSize: "sm",
  color: "fg.subtle",
});

/**
 * Every open task in the Now order, in sections: Now and Later by default,
 * or one per label or source. The order inside each comes from sortNow.
 */
// Index, not For: the groups are rebuilt on every refetch, and keying them
// by object would remount every row and close an open inline edit.
export const TaskGroupSections = (props: Props) => (
  <Index each={props.groups}>
    {(group) => (
      <Show when={group().ids.length > 0 || group().empty}>
        <h2 class={headingClass} data-testid={`task-section-${group().key}`}>
          {group().title} <span class={countClass}>{group().ids.length}</span>
        </h2>
        <Show
          when={group().ids.length > 0}
          fallback={<p class={quietClass}>{group().empty}</p>}
        >
          <TaskTree
            rootIds={group().ids}
            label={group().title}
            hostsDraft
            testId={`task-tree-${group().key}`}
          />
        </Show>
      </Show>
    )}
  </Index>
);
