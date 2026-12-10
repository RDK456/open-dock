import { View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { dotCells } from './theme-colors';

/** A time in dot-matrix digits, at most `maxWidth` wide. */
export function DotTime({ text, color, size, maxWidth }: { text: string; color: string; size: number; maxWidth: number }) {
  const { cells, columns } = dotCells(text);
  if (!columns) return null;
  const pitch = Math.min(size / 5, maxWidth / columns);
  return <Svg width={columns * pitch} height={5 * pitch} accessible accessibilityLabel={text}>
    {cells.map(([x, y]) => <Circle key={`${x}.${y}`} cx={(x + 0.5) * pitch} cy={(y + 0.5) * pitch} r={pitch * 0.4} fill={color} />)}
  </Svg>;
}

/** Speaker holes, for looks only. */
export function Grille({ color }: { color: string }) {
  return <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ flex: 1, alignItems: 'center', opacity: 0.45 }}>
    <View style={{ width: 76, flexDirection: 'row', flexWrap: 'wrap', gap: 4 }}>{Array.from({ length: 30 }, (_, index) => <View key={index} style={{ width: 4, height: 4, borderRadius: 2, backgroundColor: color }} />)}</View>
  </View>;
}
