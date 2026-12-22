// Type-check only: a part must reject style props. An unused
// `@ts-expect-error` fails `pnpm type-check`.
import { Button, IconButton } from "./button";
import { Text } from "./text";

// @ts-expect-error no style props
export const a = () => <Button px="2" />;
// @ts-expect-error no class
export const b = () => <Button class="x" />;
// @ts-expect-error no style props
export const c = () => <Text fontSize="sm" />;
// @ts-expect-error an icon button needs a label
export const d = () => <IconButton>x</IconButton>;
