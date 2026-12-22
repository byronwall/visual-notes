import { splitProps, type JSX } from "solid-js";
import { Dynamic } from "solid-js/web";
import { cva } from "styled-system/css";
import type { Native } from "./native";

const text = cva({
  variants: {
    size: { xs: { textStyle: "meta" }, sm: { textStyle: "body" } },
    tone: {
      default: { color: "fg.default" },
      muted: { color: "fg.muted" },
      subtle: { color: "fg.subtle" },
      danger: { color: "fg.danger" },
    },
    weight: {
      medium: { fontWeight: "medium" },
      semibold: { fontWeight: "semibold" },
    },
    mono: { true: { fontFamily: "mono" } },
    tabular: { true: { fontVariantNumeric: "tabular-nums" } },
    truncate: { true: { truncate: true } },
  },
});

type TextProps = Native<JSX.HTMLAttributes<HTMLElement>> & {
  as?: "p" | "span" | "div" | "label" | "code" | "h2" | "h3";
  /** Unset inherits, like the other look props. */
  size?: "xs" | "sm";
  tone?: "default" | "muted" | "subtle" | "danger";
  weight?: "medium" | "semibold";
  mono?: boolean;
  tabular?: boolean;
  truncate?: boolean;
  /** For `as="label"`. */
  for?: string;
};

export const Text = (props: TextProps) => {
  const [look, own, rest] = splitProps(
    props,
    ["size", "tone", "weight", "mono", "tabular", "truncate"],
    ["as"],
  );
  return <Dynamic component={own.as ?? "p"} {...rest} class={text(look)} />;
};
