import { ChevronDownIcon } from "lucide-solid";
import { createSignal, type JSX } from "solid-js";
import { Portal } from "solid-js/web";
import { css } from "styled-system/css";
import { Button } from "~/components/ui/button";
import * as Popover from "~/components/ui/popover";
import type { TaskLabel } from "~/services/tasks/tasks.service";
import { TaskLabelPanel } from "./TaskLabelPanel";
import type { TaskGroupBy } from "./taskGroups";

type Props = {
  labels: TaskLabel[];
  counts: Map<string, number>;
  total: number;
  selected: string | null;
  onSelect: (label: string | null) => void;
  onEdit: () => void;
  groupBy: TaskGroupBy;
  onGroupBy: (by: TaskGroupBy) => void;
  /** Phone-only content at the end of the switcher row. */
  phoneTrailing?: JSX.Element;
};

const triggerClass = css({
  justifyContent: "flex-start",
  gap: "2",
  flex: "1",
  minW: "0",
  h: "11",
  px: "1",
  fontSize: "lg",
  fontWeight: "semibold",
  color: "fg.default",
});

const triggerNameClass = css({
  minW: "0",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
});

const triggerCountClass = css({
  flexShrink: 0,
  fontSize: "sm",
  fontWeight: "normal",
  color: "fg.muted",
  fontVariantNumeric: "tabular-nums",
});

/** The label filter: a column on desktop, a switcher popover on phones. */
export const TaskLabelSelector = (props: Props) => {
  const [sheetOpen, setSheetOpen] = createSignal(false);

  const count = () =>
    props.selected ? (props.counts.get(props.selected) ?? 0) : props.total;

  const panel = (touch: boolean) => (
    <TaskLabelPanel
      labels={props.labels}
      counts={props.counts}
      total={props.total}
      selected={props.selected}
      touch={touch}
      onSelect={(label) => {
        setSheetOpen(false);
        props.onSelect(label);
      }}
      onEdit={() => {
        setSheetOpen(false);
        props.onEdit();
      }}
      groupBy={props.groupBy}
      onGroupBy={(by) => {
        setSheetOpen(false);
        props.onGroupBy(by);
      }}
    />
  );

  return (
    <nav
      aria-label="Task labels"
      data-testid="task-labels-nav"
      class={css({ display: "flex", flexDirection: "column", minH: "0" })}
    >
      <div
        class={css({
          display: { base: "none", lg: "flex" },
          flexDirection: "column",
          minH: "0",
        })}
      >
        {panel(false)}
      </div>

      <div
        class={css({
          display: { base: "flex", lg: "none" },
          alignItems: "center",
          gap: "1",
        })}
      >
        <Popover.Root
          open={sheetOpen()}
          onOpenChange={(details) => setSheetOpen(details.open)}
          positioning={{
            placement: "bottom-start",
            strategy: "fixed",
            sameWidth: true,
            gutter: 4,
          }}
        >
          <Popover.Trigger
            asChild={(triggerProps) => (
              <Button
                {...triggerProps}
                class={triggerClass}
                variant="plain"
                data-testid="task-label-switcher"
              >
                <span class={triggerNameClass}>
                  {props.selected ? `#${props.selected}` : "All tasks"}
                </span>
                <span
                  class={triggerCountClass}
                  data-testid="task-label-switcher-count"
                >
                  {count() > 0 ? count() : ""}
                </span>
                <ChevronDownIcon size={16} />
              </Button>
            )}
          />
          <Portal>
            <Popover.Positioner zIndex="popover">
              <Popover.Content
                zIndex="popover"
                w="full"
                // Room for the group buttons when the trigger is narrow.
                minW="17rem"
                maxH="calc(100dvh - 7.5rem)"
                p="1"
                display="flex"
                flexDirection="column"
                overflow="hidden"
                aria-label="Task labels"
                data-testid="task-label-sheet"
              >
                {panel(true)}
              </Popover.Content>
            </Popover.Positioner>
          </Portal>
        </Popover.Root>
        {props.phoneTrailing}
      </div>
    </nav>
  );
};
