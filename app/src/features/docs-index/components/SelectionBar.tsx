import { FolderInputIcon, TagsIcon, Trash2Icon, XIcon } from "lucide-solid";
import { Button, IconButton } from "~/ui/button";
import { Text } from "~/ui/text";
import { Box, HStack } from "styled-system/jsx";

/** Replaces the filter toolbar in place while notes are selected. */
export const SelectionBar = (props: {
  selectedCount: number;
  visibleCount: number;
  onSelectAll: () => void;
  onClear: () => void;
  onBulkMeta: () => void;
  onBulkPath: () => void;
  onDelete: () => Promise<void>;
}) => (
  <HStack gap="1" minW="0" flex="1" flexWrap="wrap">
    <IconButton
      label="Clear selection"
      title="Clear selection (Esc)"
      onClick={props.onClear}
    >
      <XIcon size={14} />
    </IconButton>
    <Box pr="2">
      <Text as="span" size="sm" weight="medium" tabular>
        {props.selectedCount} selected
      </Text>
    </Box>
    <Button
      variant="ghost"
      disabled={props.selectedCount >= props.visibleCount}
      onClick={props.onSelectAll}
    >
      Select all {props.visibleCount} shown
    </Button>
    <Box flex="1" />
    <Button variant="ghost" onClick={props.onBulkMeta}>
      <TagsIcon size={14} />
      Edit meta
    </Button>
    <Button variant="ghost" onClick={props.onBulkPath}>
      <FolderInputIcon size={14} />
      Set path
    </Button>
    <Button variant="ghost" danger onClick={() => void props.onDelete()}>
      <Trash2Icon size={14} />
      Delete
    </Button>
  </HStack>
);
