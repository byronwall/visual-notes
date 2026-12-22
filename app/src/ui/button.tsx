import { Show, splitProps, type JSX } from "solid-js";
import { css, cva } from "styled-system/css";
import type { NativeButton } from "./native";

// Panda reads these objects from the source, so keep them literal. Keyboard focus reuses the hover look; no part draws a ring.
const button = cva({
  base: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: "0",
    gap: "2",
    borderRadius: "l2",
    fontWeight: "semibold",
    whiteSpace: "nowrap",
    userSelect: "none",
    cursor: "pointer",
    outline: "none",
    transitionProperty: "background-color, border-color, color",
    transitionDuration: "120ms",
    _disabled: { layerStyle: "disabled" },
    "& svg": { flexShrink: "0" },
  },
  variants: {
    size: {
      sm: {
        textStyle: "meta",
        minH: "control.sm",
        minW: "control.sm",
        px: "2",
      },
      md: {
        textStyle: "body",
        minH: "control.md",
        minW: "control.md",
        px: "2.5",
      },
      lg: {
        textStyle: "body",
        minH: "control.lg",
        minW: "control.lg",
        px: "3",
      },
    },
    variant: {
      outline: {
        borderWidth: "1px",
        borderColor: "border.emphasized",
        _hover: { bg: "bg.hover" },
        _focusVisible: { bg: "bg.hover" },
        _active: { bg: "bg.active" },
      },
      ghost: {
        _hover: { bg: "bg.hover" },
        _focusVisible: { bg: "bg.hover" },
        _active: { bg: "bg.active" },
      },
      primary: {
        bg: "bg.primary",
        color: "fg.onPrimary",
        _hover: { bg: "bg.primaryHover" },
        _focusVisible: { bg: "bg.primaryHover" },
        _active: { bg: "bg.primaryActive" },
      },
      // Reads as text: no box, and a long label wraps.
      text: {
        px: "0",
        minW: "0",
        gap: "1",
        justifyContent: "flex-start",
        fontWeight: "normal",
        textAlign: "left",
        whiteSpace: "normal",
        overflowWrap: "anywhere",
        color: "fg.muted",
        _hover: { color: "fg.default", textDecoration: "underline" },
        _focusVisible: { color: "fg.default", textDecoration: "underline" },
        _active: { color: "fg.subtle", textDecoration: "underline" },
        "&[aria-current]": { color: "fg.default" },
        // A finger needs more height than a pointer.
        smDown: { minH: "control.md" },
      },
    },
    selected: {
      true: {
        bg: "bg.selected",
        color: "fg.selected",
        _hover: { bg: "bg.selectedHover" },
        _focusVisible: { bg: "bg.selectedHover" },
      },
    },
    fill: { true: { w: "full" } },
    square: { true: { px: "0" } },
    danger: { true: {} },
  },
  compoundVariants: [
    {
      danger: true,
      variant: ["outline", "ghost"],
      css: {
        color: "fg.danger",
        _hover: { bg: "bg.dangerHover" },
        _focusVisible: { bg: "bg.dangerHover" },
        _active: { bg: "bg.dangerActive" },
      },
    },
    {
      danger: true,
      variant: "primary",
      css: {
        bg: "bg.dangerSolid",
        color: "white",
        _hover: { bg: "bg.dangerSolidHover" },
        _focusVisible: { bg: "bg.dangerSolidHover" },
        _active: { bg: "fg.danger" },
      },
    },
    {
      danger: true,
      variant: "text",
      css: { color: "fg.danger", _hover: { color: "fg.danger" } },
    },
  ],
});

const labelClass = css({
  display: "contents",
  "[aria-busy=true] > &": { visibility: "hidden" },
});
const spinnerClass = css({
  position: "absolute",
  boxSize: "1em",
  borderRadius: "full",
  borderWidth: "2px",
  borderColor: "currentColor",
  borderBottomColor: "transparent",
  borderInlineStartColor: "transparent",
  animation: "spin 0.6s linear infinite",
});

type Shared = NativeButton & {
  size?: "sm" | "md" | "lg";
  /** Makes the button a toggle that is on or off. */
  selected?: boolean;
  danger?: boolean;
  /** Disables the button and shows a spinner; the width does not change. */
  loading?: boolean;
};

type BaseProps = Shared & {
  variant: "outline" | "ghost" | "primary" | "text";
  fill?: boolean;
  square?: boolean;
};

const Base = (props: BaseProps) => {
  const [look, own, rest] = splitProps(
    props,
    ["variant", "size", "selected", "danger", "fill", "square"],
    ["loading", "children", "disabled"],
  );
  return (
    <button
      type="button"
      aria-pressed={look.selected}
      aria-busy={own.loading ? "true" : undefined}
      {...rest}
      disabled={own.loading || own.disabled}
      class={button({
        // cva merges in this order, so a later look wins.
        size: look.size ?? "md",
        variant: look.variant,
        selected: look.selected,
        fill: look.fill,
        square: look.square,
        danger: look.danger,
      })}
    >
      <span class={labelClass}>{own.children}</span>
      <Show when={own.loading}>
        <span class={spinnerClass} aria-hidden="true" />
      </Show>
    </button>
  );
};

export const Button = (
  props: Shared & {
    /** `text` is a quiet inline action such as "Show more". */
    variant?: "outline" | "ghost" | "primary" | "text";
    fill?: boolean;
  },
) => <Base {...props} variant={props.variant ?? "outline"} />;

export const IconButton = (
  props: Omit<Shared, "aria-label"> & {
    /** Names the action; also the tooltip unless `title` says more. */
    label: string;
    variant?: "ghost" | "outline";
    children: JSX.Element;
  },
) => {
  const [own, rest] = splitProps(props, ["label"]);
  return (
    <Base
      {...rest}
      variant={props.variant ?? "ghost"}
      square
      aria-label={own.label}
      title={props.title ?? own.label}
    />
  );
};
