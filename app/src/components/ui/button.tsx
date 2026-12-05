import { ark } from "@ark-ui/solid/factory";
import {
  type ComponentProps,
  type JSX,
  Show,
  splitProps,
} from "solid-js";
import { styled } from "styled-system/jsx";
import { button } from "styled-system/recipes";
import { Loader } from "./loader";

interface ButtonLoadingProps {
  /**
   * If `true`, the button will show a loading spinner.
   * @default false
   */
  loading?: boolean | undefined;
  /**
   * The text to show while loading.
   */
  loadingText?: JSX.Element | undefined;
  /**
   * The spinner to show while loading.
   */
  spinner?: JSX.Element | undefined;
  /**
   * The placement of the spinner
   * @default "start"
   */
  spinnerPlacement?: "start" | "end" | undefined;
}

type BaseButtonProps = ComponentProps<typeof BaseButton>;
const BaseButton = styled(ark.button, button);

export interface ButtonProps extends BaseButtonProps, ButtonLoadingProps {}

export const Button = (props: ButtonProps) => {
  const [local, rest] = splitProps(props, [
    "loading",
    "loadingText",
    "children",
    "spinner",
    "spinnerPlacement",
  ]);

  return (
    <BaseButton
      {...rest}
      type={rest.type ?? "button"}
      disabled={local.loading || rest.disabled}
    >
      <Show when={local.loading} fallback={local.children}>
        <Loader
          spinner={local.spinner}
          text={local.loadingText}
          spinnerPlacement={local.spinnerPlacement}
        >
          {local.children}
        </Loader>
      </Show>
    </BaseButton>
  );
};
