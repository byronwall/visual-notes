import { Show } from "solid-js";
import {
  FilePlusIcon,
  MicIcon,
  SearchIcon,
} from "lucide-solid";
import { Box } from "styled-system/jsx";
import { Tooltip } from "~/components/ui/tooltip";
import type { SidebarNavIcon } from "./nav-items";
import {
  sidebarRowClass,
  sidebarRowLabelClass,
  sidebarShortcutClass,
} from "./SidebarNavLink";

type AppSidebarActionsProps = {
  expanded: boolean;
  /** Keyboard hints are noise in the touch drawer. */
  showShortcuts: boolean;
  onNewNoteOpen: () => void;
  onVoiceNoteStart: () => void;
  onSearchOpen: () => void;
};

/** Icon-only action with its label and shortcut in a tooltip. */
const SidebarIconAction = (props: {
  expanded: boolean;
  showShortcuts: boolean;
  label: string;
  shortcut?: string;
  icon: SidebarNavIcon;
  onClick: () => void;
}) => (
  <Tooltip
    content={[props.label, props.showShortcuts && props.shortcut]
      .filter(Boolean)
      .join("  ")}
    openDelay={150}
    closeDelay={0}
    positioning={{ placement: props.expanded ? "bottom" : "right", gutter: 8 }}
  >
    <button
      type="button"
      class={sidebarRowClass}
      data-collapsed=""
      data-icon-only={props.expanded ? "" : undefined}
      aria-label={props.label}
      aria-keyshortcuts={props.shortcut?.replace("⌘", "Meta+")}
      onClick={() => props.onClick()}
    >
      <props.icon size={16} strokeWidth={1.8} />
    </button>
  </Tooltip>
);

/**
 * Search, New note, and Voice note on one row: search is the wide target,
 * the rest are icons. The collapsed rail stacks all three as icons.
 */
export const AppSidebarActions = (props: AppSidebarActionsProps) => {
  return (
    <Box
      display="flex"
      flexDirection={props.expanded ? "row" : "column"}
      alignItems="center"
      gap="0.5"
    >
      <Show
        when={props.expanded}
        fallback={
          <SidebarIconAction
            expanded={false}
            showShortcuts={props.showShortcuts}
            label="Search"
            shortcut="⌘K"
            icon={SearchIcon}
            onClick={props.onSearchOpen}
          />
        }
      >
        <button
          type="button"
          class={sidebarRowClass}
          data-variant="field"
          aria-label="Search"
          aria-keyshortcuts="Meta+K"
          onClick={() => props.onSearchOpen()}
        >
          <SearchIcon size={16} strokeWidth={1.8} />
          <Box as="span" class={sidebarRowLabelClass}>
            Search
          </Box>
          <Show when={props.showShortcuts}>
            <Box as="kbd" class={sidebarShortcutClass}>
              ⌘K
            </Box>
          </Show>
        </button>
      </Show>
      <SidebarIconAction
        expanded={props.expanded}
        showShortcuts={props.showShortcuts}
        label="New note"
        shortcut="⌘D"
        icon={FilePlusIcon}
        onClick={props.onNewNoteOpen}
      />
      <SidebarIconAction
        expanded={props.expanded}
        showShortcuts={props.showShortcuts}
        label="Voice note"
        icon={MicIcon}
        onClick={props.onVoiceNoteStart}
      />
    </Box>
  );
};
