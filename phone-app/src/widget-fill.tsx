import { useContext } from 'react';
import { useTheme, WidgetFill } from './theme';

export { WidgetFill } from './theme';

/** The fill for a tile inside a widget: as see-through as the widget itself, so 0% shows only the wallpaper. */
export function useInnerFill() {
  const share = useContext(WidgetFill);
  const { colors } = useTheme();
  return share >= 1 ? null : { backgroundColor: colors.bg };
}
