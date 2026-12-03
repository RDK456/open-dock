import { createContext, useContext } from 'react';
import { useTheme } from './theme';
import { fade } from './wallpaper';

/** How solid the widget's background is (0–1), set by its Background slider; the tiles inside follow it. */
export const WidgetFill = createContext(1);

/** The fill for a tile inside a widget: as see-through as the widget itself, so 0% shows only the wallpaper. */
export function useInnerFill() {
  const share = useContext(WidgetFill);
  const { colors } = useTheme();
  return share >= 1 ? null : { backgroundColor: fade(colors.bg, share * 0.9) };
}
