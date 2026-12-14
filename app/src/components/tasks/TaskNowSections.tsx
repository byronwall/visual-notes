import { Show } from "solid-js";
import { css } from "styled-system/css";
import { TaskTree } from "./TaskTree";

type Props = {
  nowIds: string[];
  laterIds: string[];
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
 * Every open task in the Now order, in two sections: Now (urgent, overdue,
 * due today, high) and Later (the rest). The order comes from sortNow.
 */
export const TaskNowSections = (props: Props) => (
  <>
    <h2 class={headingClass} data-testid="task-section-now">
      Now <span class={countClass}>{props.nowIds.length}</span>
    </h2>
    <Show
      when={props.nowIds.length > 0}
      fallback={
        <p class={quietClass}>Nothing urgent, overdue, due today, or high.</p>
      }
    >
      <TaskTree
        rootIds={props.nowIds}
        label="Now"
        hostsDraft
        testId="task-tree-now"
      />
    </Show>
    <Show when={props.laterIds.length > 0}>
      <h2 class={headingClass} data-testid="task-section-later">
        Later <span class={countClass}>{props.laterIds.length}</span>
      </h2>
      <TaskTree
        rootIds={props.laterIds}
        label="Later"
        hostsDraft
        testId="task-tree-later"
      />
    </Show>
  </>
);
