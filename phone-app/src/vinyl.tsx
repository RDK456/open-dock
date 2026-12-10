import { useEffect, useState } from 'react';
import { Animated, Easing, Image, StyleSheet, View } from 'react-native';
import { usePrefs } from './prefs';
import { useTheme } from './theme';

/** Now Playing's record: the cover as the label of a disc that turns while music plays. */
export function Vinyl({ size, art, spinning }: { size: number; art?: string; spinning: boolean }) {
  const { colors } = useTheme();
  const still = !usePrefs().motion;
  const [turn] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!spinning || still) return;
    const loop = Animated.loop(Animated.timing(turn, { toValue: 1, duration: 3600, easing: Easing.linear, useNativeDriver: true }));
    loop.start();
    return () => { loop.stop(); turn.setValue(0); };
  }, [spinning, still, turn]);
  const label = size * 0.52;
  const round = (extent: number) => ({ width: extent, height: extent, borderRadius: extent / 2, alignItems: 'center' as const, justifyContent: 'center' as const });
  return <Animated.View style={[round(size), styles.disc, { transform: [{ rotate: turn.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] }) }] }]}>
    <View style={[round(size * 0.78), styles.groove]}>
      <View style={[round(label), { overflow: 'hidden', backgroundColor: colors.accent }]}>
        {art ? <Image source={{ uri: art }} style={{ width: label, height: label }} resizeMode="cover" /> : null}
        <View style={[round(size * 0.08), styles.hole]} />
      </View>
    </View>
  </Animated.View>;
}

const styles = StyleSheet.create({
  disc: { backgroundColor: 'black' },
  groove: { borderWidth: 1, borderColor: 'dimgray' },
  hole: { position: 'absolute', backgroundColor: 'black' },
});
