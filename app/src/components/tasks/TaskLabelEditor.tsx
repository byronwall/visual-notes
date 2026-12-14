import { useAction } from "@solidjs/router";
import { Trash2Icon } from "lucide-solid";
import { createSignal, For, Show } from "solid-js";
import { css } from "styled-system/css";
import { Button } from "~/components/ui/button";
import { IconButton } from "~/components/ui/icon-button";
import { RowList, RowListRow } from "~/components/ui/row-list";
import { SimpleDialog } from "~/components/ui/simple-dialog";
import { labelSlug } from "~/services/tasks/task-labels";
import {
  createTaskLabel,
  deleteTaskLabel,
  updateTaskLabel,
  type TaskLabel,
} from "~/services/tasks/tasks.service";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  labels: TaskLabel[];
  counts: Map<string, number>;
  /** After any change lands, so the page refetches labels and tasks. */
  onChanged: () => void;
};

/** A change that touches tasks waits for a second click. */
type Pending =
  | { kind: "merge"; label: TaskLabel; into: string }
  | { kind: "remove"; label: TaskLabel };

// Phones: name and remove on one line, meaning below.
const colsClass = css({
  alignSelf: "stretch",
  columnGap: "2",
  gridTemplateColumns: {
    base: "minmax(0, 1fr) 0 auto",
    md: "10rem minmax(0, 1fr) 2.5rem auto",
  },
});

const rowClass = css({
  rowGap: "1",
  py: "1.5",
  borderBottomWidth: "1px",
  borderColor: "border",
});

const fieldClass = css({
  h: "8",
  w: "full",
  minW: "0",
  px: "2",
  borderRadius: "l2",
  bg: "bg.default",
  boxShadow: "inset 0 0 0 1px token(colors.gray.a6)",
  // iOS Safari zooms the page when it focuses text smaller than 16px.
  fontSize: { base: "md", md: "sm" },
  color: "fg.default",
  outline: "none",
  _focusVisible: { boxShadow: "inset 0 0 0 2px token(colors.border.focus)" },
  _placeholder: { color: "fg.subtle" },
});

const meaningClass = css({
  gridRow: { base: "2", md: "auto" },
  gridColumn: { base: "1 / -1", md: "auto" },
});

const endClass = css({
  gridRow: { base: "1", md: "auto" },
  gridColumn: { base: "3", md: "auto" },
});

const countClass = css({
  fontSize: "xs",
  color: "fg.subtle",
  textAlign: "right",
  fontVariantNumeric: "tabular-nums",
  display: { base: "none", md: "block" },
});

const noticeClass = css({
  gridColumn: "1 / -1",
  display: "flex",
  alignItems: "center",
  flexWrap: "wrap",
  gap: "2",
  fontSize: "sm",
  color: "fg.default",
});

const plural = (count: number) => `${count} ${count === 1 ? "task" : "tasks"}`;

/**
 * Add, rename, merge and remove labels, and set the one-line meaning agents
 * read. Renaming to another label's name merges into it.
 */
export const TaskLabelEditor = (props: Props) => {
  const runCreate = useAction(createTaskLabel);
  const runUpdate = useAction(updateTaskLabel);
  const runDelete = useAction(deleteTaskLabel);
  const [pending, setPending] = createSignal<Pending | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [newName, setNewName] = createSignal("");
  const [newMeaning, setNewMeaning] = createSignal("");

  const count = (label: TaskLabel) => props.counts.get(label.name) ?? 0;

  const run = async (write: () => Promise<unknown>) => {
    setError(null);
    try {
      await write();
    } catch (err) {
      console.error("[tasks] label change failed", err);
      setError(err instanceof Error ? err.message : "Could not save the label");
    }
    props.onChanged();
  };

  const commitName = (label: TaskLabel, input: HTMLInputElement) => {
    const name = labelSlug(input.value);
    if (!name || name === label.name) {
      input.value = label.name;
      return;
    }
    if (props.labels.some((other) => other.name === name)) {
      setPending({ kind: "merge", label, into: name });
      return;
    }
    input.value = name;
    void run(() => runUpdate({ id: label.id, name }));
  };

  const commitMeaning = (label: TaskLabel, value: string) => {
    if (value.trim() === label.meaning) return;
    void run(() => runUpdate({ id: label.id, meaning: value }));
  };

  const add = () => {
    const name = labelSlug(newName());
    if (!name) return;
    const meaning = newMeaning();
    setNewName("");
    setNewMeaning("");
    void run(() => runCreate({ name, meaning }));
  };

  const confirm = () => {
    const change = pending();
    setPending(null);
    if (!change) return;
    if (change.kind === "merge")
      void run(() => runUpdate({ id: change.label.id, name: change.into }));
    else void run(() => runDelete({ id: change.label.id }));
  };

  let doneRef: HTMLButtonElement | undefined;

  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Enter") (event.currentTarget as HTMLElement).blur();
  };

  return (
    <SimpleDialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) setPending(null);
        props.onOpenChange(open);
      }}
      title="Labels"
      description="Agents may only use these labels, and read each meaning to pick one. Rename a label to another's name to merge them."
      maxW="44rem"
      phoneSheet
      closeOnInteractOutside={false}
      // A name field would open the phone keyboard on arrival.
      initialFocusEl={() => doneRef ?? null}
      footer={
        <Button
          ref={doneRef}
          size="sm"
          variant="solid"
          data-testid="task-label-editor-done"
          onClick={() => {
            setPending(null);
            props.onOpenChange(false);
          }}
        >
          Done
        </Button>
      }
    >
      <RowList class={colsClass} data-testid="task-label-editor">
        <For each={props.labels}>
          {(label) => (
            <RowListRow
              class={rowClass}
              data-testid={`task-label-row-${label.name}`}
            >
              <input
                class={fieldClass}
                value={label.name}
                aria-label={`Name of #${label.name}`}
                onBlur={(event) => commitName(label, event.currentTarget)}
                onKeyDown={onKey}
              />
              <input
                class={`${fieldClass} ${meaningClass}`}
                value={label.meaning}
                placeholder="When should an agent use it?"
                aria-label={`Meaning of #${label.name}`}
                onBlur={(event) => commitMeaning(label, event.currentTarget.value)}
                onKeyDown={onKey}
              />
              <span class={countClass}>{count(label) || ""}</span>
              <IconButton
                size="sm"
                variant="plain"
                class={endClass}
                aria-label={`Remove #${label.name}`}
                onClick={() => setPending({ kind: "remove", label })}
              >
                <Trash2Icon size={14} />
              </IconButton>
              <Show
                when={(() => {
                  const change = pending();
                  return change?.label.id === label.id ? change : null;
                })()}
              >
                {(change) => (
                  <div class={noticeClass} role="alert">
                    <span>
                      {change().kind === "merge"
                        ? `Merge #${label.name} into #${(change() as { into: string }).into}? ${plural(count(label))} change.`
                        : `Remove #${label.name} from ${plural(count(label))}?`}
                    </span>
                    <Button size="xs" variant="solid" onClick={confirm}>
                      {change().kind === "merge" ? "Merge" : "Remove"}
                    </Button>
                    <Button
                      size="xs"
                      variant="plain"
                      onClick={() => {
                        setPending(null);
                        props.onChanged();
                      }}
                    >
                      Cancel
                    </Button>
                  </div>
                )}
              </Show>
            </RowListRow>
          )}
        </For>

        <RowListRow
          as="form"
          class={rowClass}
          onSubmit={(event: SubmitEvent) => {
            event.preventDefault();
            add();
          }}
        >
          <input
            class={fieldClass}
            value={newName()}
            placeholder="new-label"
            aria-label="New label name"
            data-testid="task-label-new-name"
            onInput={(event) => setNewName(event.currentTarget.value)}
          />
          <input
            class={`${fieldClass} ${meaningClass}`}
            value={newMeaning()}
            placeholder="When should an agent use it?"
            aria-label="New label meaning"
            onInput={(event) => setNewMeaning(event.currentTarget.value)}
          />
          <span class={countClass} />
          <Button
            type="submit"
            size="sm"
            variant="outline"
            class={endClass}
            data-testid="task-label-add"
            disabled={!labelSlug(newName())}
          >
            Add
          </Button>
        </RowListRow>

        <Show when={error()}>
          {(message) => (
            <p
              role="alert"
              class={css({
                gridColumn: "1 / -1",
                mt: "2",
                fontSize: "sm",
                color: "red.11",
              })}
            >
              {message()}
            </p>
          )}
        </Show>
      </RowList>
    </SimpleDialog>
  );
};
