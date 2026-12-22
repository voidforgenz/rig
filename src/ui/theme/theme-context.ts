import { createContext, useContext } from "solid-js";
import type { Theme } from "./theme.ts";

export const ThemeContext = createContext<Theme>();

export function useTheme(): Theme {
  const theme = useContext(ThemeContext);
  if (!theme) throw new Error("useTheme outside ThemeContext");
  return theme;
}
