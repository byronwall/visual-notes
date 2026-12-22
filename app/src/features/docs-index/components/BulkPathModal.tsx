import { Show, createSignal, type VoidComponent } from "solid-js";
import { PathEditor } from "~/components/PathEditor";
import { SimpleDialog } from "~/components/ui/simple-dialog";
import { Button } from "~/ui/button";
import { Text } from "~/ui/text";
import { selectedLabel } from "./BulkMetaModal";
import { Stack } from "styled-system/jsx";

export const BulkPathModal: VoidComponent<{
  open: boolean;
  onClose: () => void;
  selectedCount: number;
  onApply: (path: string) => Promise<void>;
}> = (props) => {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | undefined>(undefined);
  const [draftPath, setDraftPath] = createSignal("");

  const handleApply = async () => {
    if (busy()) return;
    setBusy(true);
    setError(undefined);
    try {
      await props.onApply(draftPath());
      props.onClose();
      setDraftPath("");
    } catch (e) {
      setError((e as Error).message || "Failed to apply path");
    } finally {
      setBusy(false);
    }
  };

  const handleClose = () => {
    if (busy()) return;
    setDraftPath("");
    props.onClose();
  };

  return (
    <SimpleDialog
      open={props.open}
      onClose={handleClose}
      title="Bulk set path"
      description={selectedLabel(props.selectedCount)}
      closeOnInteractOutside={false}
    >
      <Stack gap="1">
        <Show when={error()}>
          <Text size="xs" tone="danger" role="alert">
            {error()}
          </Text>
        </Show>
        <Text size="xs" tone="muted">
          Path
        </Text>
        <PathEditor
          autoFocus
          onChange={setDraftPath}
          actions={
            <>
              <Button size="lg" onClick={handleClose}>
                Cancel
              </Button>
              <Button
                variant="primary"
                size="lg"
                loading={busy()}
                onClick={handleApply}
              >
                Apply to {props.selectedCount}{" "}
                {props.selectedCount === 1 ? "note" : "notes"}
              </Button>
            </>
          }
        />
      </Stack>
    </SimpleDialog>
  );
};
