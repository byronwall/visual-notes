import { splitProps, type JSX } from "solid-js";
import { Dynamic } from "solid-js/web";
import { cva, cx } from "styled-system/css";
import type { NativeButton } from "./native";

const row = cva({
  base: {
    display: "flex",
    gap: "2",
    boxSizing: "content-box",
    w: "full",
    px: "bleed",
    mx: "-bleed",
    borderRadius: "l2",
    textAlign: "left",
    cursor: "pointer",
    outline: "none",
    _hover: { bg: "bg.hover" },
    _focusVisible: { bg: "bg.hover" },
    _active: { bg: "bg.active" },
  },
  variants: {
    selected: {
      true: {
        bg: "bg.selected",
        _hover: { bg: "bg.selectedHover" },
        _focusVisible: { bg: "bg.selectedHover" },
      },
    },
  },
});

type RowProps = {
  selected?: boolean;
  /** Layout of the cells inside; the row owns its states and inset. */
  class?: string;
} & (
  | (NativeButton & { as?: "button" })
  | (Omit<JSX.AnchorHTMLAttributes<HTMLAnchorElement>, "class" | "style"> & {
      as: "a";
    })
);

/** A full-width item where the whole line is the target. */
export const Row = (props: RowProps) => {
  const [own, rest] = splitProps(props, ["as", "selected", "class"]);
  const link = () => own.as === "a";
  return (
    <Dynamic
      component={own.as ?? "button"}
      type={link() ? undefined : "button"}
      aria-pressed={link() ? undefined : own.selected}
      aria-current={link() && own.selected ? "page" : undefined}
      {...rest}
      class={cx(row({ selected: own.selected }), own.class)}
    />
  );
};
