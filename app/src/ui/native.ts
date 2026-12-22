import type { JSX } from "solid-js";

/** Native attributes without the ones that would restyle a part. */
export type Native<T> = Omit<T, "class" | "classList" | "style">;
export type NativeButton = Native<JSX.ButtonHTMLAttributes<HTMLButtonElement>>;
