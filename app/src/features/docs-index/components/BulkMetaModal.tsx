import {
  For,
  Show,
  createMemo,
  createSignal,
  type VoidComponent,
} from "solid-js";
import { Button } from "~/ui/button";
import { Text } from "~/ui/text";
import { Input } from "~/components/ui/input";
import type { SimpleSelectItem } from "~/components/ui/simple-select";
import { SimpleSelect } from "~/components/ui/simple-select";
import { SimpleDialog } from "~/components/ui/simple-dialog";
import { css } from "styled-system/css";
import { Grid, HStack, Stack } from "styled-system/jsx";

type BulkMetaAction =
  | { type: "add"; key: string; value: string | number | boolean | null }
  | { type: "update"; key: string; value: string | number | boolean | null }
  | { type: "remove"; key: string };

const actionItems: SimpleSelectItem[] = [
  { label: "Add key if missing", value: "add" },
  { label: "Update key value", value: "update" },
  { label: "Remove key", value: "remove" },
];

const valueTypeItems: SimpleSelectItem[] = [
  { label: "string", value: "string" },
  { label: "number", value: "number" },
  { label: "boolean (true/false)", value: "boolean" },
  { label: "null", value: "null" },
];

const labelLook = {
  fontSize: "xs",
  color: "fg.muted",
  fontWeight: "normal",
} as const;
const fieldClass = css({
  display: "flex",
  flexDirection: "column",
  gap: "1.5",
  md: { "&[data-wide]": { gridColumn: "span 2" } },
});

export const selectedLabel = (n: number) =>
  `${n.toLocaleString()} ${n === 1 ? "note" : "notes"} selected`;

export const BulkMetaModal: VoidComponent<{
  open: boolean;
  onClose: () => void;
  selectedCount: number;
  onApply: (actions: BulkMetaAction[]) => Promise<boolean>;
}> = (props) => {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | undefined>(undefined);
  const [actions, setActions] = createSignal<BulkMetaAction[]>([]);

  const [draftType, setDraftType] = createSignal<"add" | "update" | "remove">(
    "add",
  );
  const [draftKey, setDraftKey] = createSignal("");
  const [draftValueType, setDraftValueType] = createSignal<
    "string" | "number" | "boolean" | "null"
  >("string");
  const [draftValueRaw, setDraftValueRaw] = createSignal("");

  let keyInput: HTMLInputElement | undefined;

  const canAdd = createMemo(() => {
    const t = draftType();
    const k = draftKey().trim();
    if (!k) return false;
    if (t === "remove") return true;
    // add/update require a value
    if (draftValueType() === "null") return true;
    return draftValueRaw().trim().length > 0;
  });

  const parseDraftValue = (): string | number | boolean | null => {
    const vt = draftValueType();
    if (vt === "null") return null;
    if (vt === "boolean") return /^true$/i.test(draftValueRaw().trim());
    if (vt === "number") {
      const n = Number(draftValueRaw());
      return Number.isFinite(n) ? n : 0;
    }
    return draftValueRaw();
  };

  const handleAddAction = () => {
    if (!canAdd()) return;
    const k = draftKey().trim();
    const t = draftType();
    if (t === "remove") {
      setActions((prev) => [...prev, { type: "remove", key: k }]);
    } else {
      const v = parseDraftValue();
      setActions((prev) => [
        ...prev,
        { type: t, key: k, value: v } as BulkMetaAction,
      ]);
    }
    setDraftKey("");
    setDraftValueRaw("");
  };

  const makeRemoveAt = (i: number) => () => {
    setActions((prev) => prev.filter((_, idx) => idx !== i));
  };

  const handleDraftTypeChange = (value: string) => {
    if (value === "add" || value === "update" || value === "remove") {
      setDraftType(value);
      return;
    }
    setDraftType("add");
  };

  const handleDraftValueTypeChange = (value: string) => {
    if (
      value === "string" ||
      value === "number" ||
      value === "boolean" ||
      value === "null"
    ) {
      setDraftValueType(value);
      return;
    }
    setDraftValueType("string");
  };

  const handleApply = async () => {
    if (busy() || actions().length === 0) return;
    setBusy(true);
    setError(undefined);
    try {
      const applied = await props.onApply(actions());
      if (!applied) return;
      setActions([]);
      props.onClose();
    } catch (e) {
      setError((e as Error).message || "Failed to apply metadata");
    } finally {
      setBusy(false);
    }
  };

  const handleClose = () => {
    if (busy()) return;
    setActions([]);
    setError(undefined);
    props.onClose();
  };

  const handleReviewSelection = () => {
    if (busy()) return;
    setError(undefined);
    props.onClose();
  };

  return (
    <SimpleDialog
      open={props.open}
      onClose={handleClose}
      title="Bulk edit metadata"
      description={selectedLabel(props.selectedCount)}
      closeOnInteractOutside={false}
      initialFocusEl={() => keyInput ?? null}
      footer={
        <>
          <Button size="lg" onClick={handleClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="lg"
            loading={busy()}
            disabled={actions().length === 0}
            onClick={handleApply}
          >
            Apply to {props.selectedCount}{" "}
            {props.selectedCount === 1 ? "note" : "notes"}
          </Button>
        </>
      }
    >
      <Stack gap="3">
        <Show when={error()}>
          <Stack gap="2" alignItems="flex-start">
            <Text size="xs" tone="danger" role="alert">
              {error()}
            </Text>
            <Button disabled={busy()} onClick={handleReviewSelection}>
              Review selection
            </Button>
          </Stack>
        </Show>

        <Grid
          gridTemplateColumns={{
            base: "1fr",
            md: "repeat(5, minmax(0, 1fr))",
          }}
          gap="2"
          alignItems="end"
        >
          <SimpleSelect
            items={actionItems}
            value={draftType()}
            onChange={handleDraftTypeChange}
            label="Action"
            labelProps={labelLook}
            size="sm"
            sameWidth
          />
          <label class={fieldClass} data-wide>
            <Text as="span" size="xs" tone="muted">
              Key
            </Text>
            <Input
              ref={keyInput}
              size="sm"
              placeholder="e.g. tag or has_relative_image"
              value={draftKey()}
              onInput={(e) => setDraftKey(e.currentTarget.value)}
            />
          </label>
          <Show when={draftType() !== "remove"}>
            <SimpleSelect
              items={valueTypeItems}
              value={draftValueType()}
              onChange={handleDraftValueTypeChange}
              label="Value type"
              labelProps={labelLook}
              size="sm"
              sameWidth
            />
            <Show when={draftValueType() !== "null"}>
              <label class={fieldClass}>
                <Text as="span" size="xs" tone="muted">
                  Value
                </Text>
                <Input
                  size="sm"
                  placeholder="value"
                  value={draftValueRaw()}
                  onInput={(e) => setDraftValueRaw(e.currentTarget.value)}
                />
              </label>
            </Show>
          </Show>
          <Button
            size="lg"
            fill
            disabled={!canAdd() || busy()}
            onClick={handleAddAction}
          >
            Add to list
          </Button>
        </Grid>

        <Stack gap="2" borderTopWidth="1px" pt="3">
          <Text size="xs" tone="muted" weight="semibold">
            Pending actions
          </Text>
          <For
            each={actions()}
            fallback={
              <Text size="xs" tone="muted">
                No actions added.
              </Text>
            }
          >
            {(a, i) => (
              <HStack justifyContent="space-between">
                <Text as="div" size="sm" truncate>
                  <Text as="span" weight="semibold">
                    {a.type}
                  </Text>{" "}
                  <Text as="code" size="xs" mono>
                    {a.key}
                    {a.type === "remove" ? "" : ` \u2192 ${String(a.value)}`}
                  </Text>
                </Text>
                <Button variant="ghost" onClick={makeRemoveAt(i())}>
                  Remove
                </Button>
              </HStack>
            )}
          </For>
        </Stack>
      </Stack>
    </SimpleDialog>
  );
};
