import {
  ArrowRightLeftIcon,
  ChevronRightIcon,
  EllipsisIcon,
  ListPlusIcon,
  SignpostIcon,
  SquarePenIcon,
  Trash2Icon,
} from "lucide-solid";
import { batch, createSignal, For, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { HStack } from "styled-system/jsx";
import { IconButton } from "~/components/ui/icon-button";
import { Kbd } from "~/components/ui/kbd";
import * as Menu from "~/components/ui/menu";
import type { TaskStatus } from "~/services/tasks/tasks.service";
import {
  STATUS_META,
  STATUS_ORDER,
  TaskStatusIcon,
  statusColorClass,
} from "./TaskStatusIcon";

export type TaskRowMenuHandle = {
  /** Opens this menu at a pointer position, for a right-click on the row. */
  openAt: (x: number, y: number) => void;
};

type Props = {
  ref?: (handle: TaskRowMenuHandle) => void;
  taskLabel: string;
  status: TaskStatus;
  class?: string;
  onStatus: (status: TaskStatus) => void;
  onEditDetails: () => void;
  onAddSubtask: () => void;
  /** Opens this task's decision map, or starts one. */
  onMapOut: () => void;
  onDelete: () => void;
  /** Lists the task can move to; the submenu hides when there are none. */
  otherLists: { id: string; name: string }[];
  onMoveToList: (listId: string) => void;
};

export const TaskRowMenu = (props: Props) => {
  // Focus moves around until the menu has closed, and an empty draft row cancels
  // when it loses focus, so Add subtask waits for that.
  let afterClose: (() => void) | undefined;

  const [open, setOpen] = createSignal(false);
  /** Where a right-click opened the menu; null hangs it off the "…" button. */
  const [point, setPoint] = createSignal<{ x: number; y: number } | null>(null);
  // A right-click on the row of an open menu closes it, then opens it again at
  // the new point. The library cannot move an open menu, and it drops one that
  // reopens before the old one has left.
  const [moving, setMoving] = createSignal(false);
  props.ref?.({
    openAt: (x, y) => {
      const wasOpen = open();
      batch(() => {
        setPoint({ x, y });
        setMoving(wasOpen);
        setOpen(!wasOpen);
      });
    },
  });

  // `overlap` lets the menu slide over its anchor near a screen edge, so it
  // shows whole instead of scrolling.
  const positioning = () => {
    const at = point();
    return at
      ? {
          placement: "bottom-start" as const,
          overlap: true,
          getAnchorRect: () => ({ ...at, width: 0, height: 0 }),
        }
      : { placement: "bottom-end" as const, overlap: true };
  };

  return (
    <Menu.Root
      size="sm"
      open={open()}
      onOpenChange={(details) => setOpen(details.open)}
      positioning={positioning()}
      onExitComplete={() => {
        if (moving()) {
          batch(() => {
            setMoving(false);
            setOpen(true);
          });
          return;
        }
        // The next open hangs off the "…" button unless a right-click says else.
        setPoint(null);
        afterClose?.();
        afterClose = undefined;
      }}
    >
      <Menu.Trigger
        asChild={(triggerProps) => (
          <IconButton
            {...triggerProps}
            size="2xs"
            variant="plain"
            class={props.class}
            aria-label={`Actions for ${props.taskLabel}`}
            data-reveal=""
          >
            <EllipsisIcon size={14} />
          </IconButton>
        )}
      />
      <Portal>
        <Menu.Positioner zIndex="popover">
          {/* The recipe caps menus at 24rem, which cuts this one off. */}
          <Menu.Content
            zIndex="popover"
            maxH="var(--available-height)"
            // A moving menu skips its fade out, so it lands at once.
            style={moving() ? { animation: "none" } : undefined}
          >
            <Menu.RadioItemGroup
              value={props.status}
              onValueChange={(details) =>
                props.onStatus(details.value as TaskStatus)
              }
            >
              <For each={STATUS_ORDER}>
                {(status) => (
                  <Menu.RadioItem value={status}>
                    <HStack gap="2" flex="1">
                      <span class={statusColorClass} data-status={status}>
                        <TaskStatusIcon status={status} size={14} />
                      </span>
                      <Menu.ItemText>{STATUS_META[status].label}</Menu.ItemText>
                    </HStack>
                    <Show when={STATUS_META[status].shortcut}>
                      {(key) => <Kbd size="sm">{key()}</Kbd>}
                    </Show>
                    <Menu.ItemIndicator />
                  </Menu.RadioItem>
                )}
              </For>
            </Menu.RadioItemGroup>
            <Menu.Separator />
            <Menu.Item value="details" onSelect={props.onEditDetails}>
              <HStack gap="2" flex="1">
                <SquarePenIcon size={14} />
                Edit details
              </HStack>
              <Kbd size="sm">⌘↵</Kbd>
            </Menu.Item>
            <Menu.Item
              value="subtask"
              onSelect={() => (afterClose = props.onAddSubtask)}
            >
              <HStack gap="2" flex="1">
                <ListPlusIcon size={14} />
                Add subtask
              </HStack>
            </Menu.Item>
            <Menu.Item value="map-out" onSelect={() => props.onMapOut()}>
              <HStack gap="2" flex="1">
                <SignpostIcon size={14} />
                Map this out
              </HStack>
            </Menu.Item>
            <Show when={props.otherLists.length > 0}>
              <Menu.Root positioning={{ placement: "right-start", gutter: 2 }}>
                <Menu.TriggerItem>
                  <HStack gap="2" flex="1">
                    <ArrowRightLeftIcon size={14} />
                    Move to list
                  </HStack>
                  <ChevronRightIcon size={14} />
                </Menu.TriggerItem>
                <Portal>
                  <Menu.Positioner zIndex="popover">
                    <Menu.Content zIndex="popover" maxH="64" overflowY="auto">
                      <For each={props.otherLists}>
                        {(list) => (
                          <Menu.Item
                            value={`list-${list.id}`}
                            onSelect={() => props.onMoveToList(list.id)}
                          >
                            {list.name}
                          </Menu.Item>
                        )}
                      </For>
                    </Menu.Content>
                  </Menu.Positioner>
                </Portal>
              </Menu.Root>
            </Show>
            <Menu.Separator />
            <Menu.Item value="delete" color="red.11" onSelect={props.onDelete}>
              <HStack gap="2" flex="1">
                <Trash2Icon size={14} />
                Delete task
              </HStack>
            </Menu.Item>
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  );
};
