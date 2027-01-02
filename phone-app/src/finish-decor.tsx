import { StyleSheet, View } from 'react-native';
import Svg, { Circle, Defs, Line, Pattern, Rect } from 'react-native-svg';
import { useContext } from 'react';
import { useTheme, WidgetFill } from './theme';
import { finishColors } from './theme-colors';

/** The drawing some finishes carry over the tile (window dots, stripes, a drawing grid, scanlines). Never takes touches. */
export function FinishDecor({ finish }: { finish?: string }) {
  const { colors } = useTheme();
  const share = useContext(WidgetFill);
  if (finish !== 'window' && finish !== 'stripe' && finish !== 'blueprint' && finish !== 'crt') return null;
  const { text, accent, red, star, mint } = finishColors(finish, colors);
  return <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.clip, { opacity: share }]}>
    <Svg width="100%" height="100%">
      {finish === 'window' ? [red, star, mint].map((fill, at) => <Circle key={fill} cx={12 + at * 11} cy={10} r={3.5} fill={fill} />) : <>
        <Defs>
          <Pattern id={finish} width={finish === 'blueprint' ? 20 : finish === 'crt' ? 4 : 14} height={finish === 'blueprint' ? 20 : finish === 'crt' ? 4 : 14} patternUnits="userSpaceOnUse" patternTransform={finish === 'stripe' ? 'rotate(45)' : undefined}>
            {finish === 'blueprint' ? <><Line x1="0" y1="0" x2="20" y2="0" stroke={text} strokeWidth={1} opacity={0.18} /><Line x1="0" y1="0" x2="0" y2="20" stroke={text} strokeWidth={1} opacity={0.18} /></>
              : finish === 'crt' ? <Rect width="4" height="1.5" fill={text} opacity={0.08} />
              : <Rect width="5" height="14" fill={accent} opacity={0.09} />}
          </Pattern>
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${finish})`} />
      </>}
    </Svg>
  </View>;
}

const styles = StyleSheet.create({ clip: { overflow: 'hidden', borderRadius: 12 } });
