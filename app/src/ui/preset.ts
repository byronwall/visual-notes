import { definePreset } from "@pandacss/dev";

/**
 * Tokens the parts in this folder read, named by role. An app maps `gray`,
 * `blue` and `red` to its own scales. Keep `@pandacss/preset-panda` in the
 * app's `presets` list too: naming any preset drops the default one.
 */
export const uiPreset = definePreset({
  name: "ui",
  theme: {
    extend: {
      textStyles: {
        body: { value: { fontSize: "sm", lineHeight: "1.25rem" } },
        meta: { value: { fontSize: "xs", lineHeight: "1.125rem" } },
      },
      tokens: {
        sizes: {
          control: {
            sm: { value: "1.5rem" },
            md: { value: "2rem" },
            lg: { value: "2.25rem" },
          },
        },
      },
      semanticTokens: {
        colors: {
          bg: {
            // Hover is neutral; selected uses the accent tint, so the two
            // never look alike.
            hover: { value: "{colors.gray.a3}" },
            active: { value: "{colors.gray.a4}" },
            selected: { value: "{colors.blue.a3}" },
            selectedHover: { value: "{colors.blue.a4}" },
            primary: { value: "{colors.gray.12}" },
            primaryHover: { value: "{colors.gray.11}" },
            primaryActive: { value: "{colors.gray.10}" },
            dangerHover: { value: "{colors.red.a3}" },
            dangerActive: { value: "{colors.red.a4}" },
            dangerSolid: { value: "{colors.red.9}" },
            dangerSolidHover: { value: "{colors.red.10}" },
          },
          fg: {
            danger: { value: "{colors.red.11}" },
            selected: { value: "{colors.blue.12}" },
            onPrimary: {
              value: { base: "{colors.white}", _dark: "{colors.gray.1}" },
            },
          },
        },
        spacing: {
          // Inner padding of a hoverable row or tab. Its container pulls out
          // by the same amount (`mx: "-bleed"`), so the row's text sits on the
          // page's content edge and only the hover fill reaches past it.
          bleed: { value: "{spacing.2}" },
        },
      },
    },
  },
});
