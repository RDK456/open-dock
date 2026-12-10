import { darkColors, DESIGNS, isNewLook, keyLook, lightColors, LOOK_THEMES, LOOKS, tileAt, type Look } from './phone-colors';

/** Every design as a small picture of itself: its background and three of its keys. */
export function LookGallery({ value, scheme, onChange }: { value: string; scheme: 'light' | 'dark'; onChange: (look: Look) => void }) {
  return <div className="look-gallery" role="radiogroup" aria-label="Design">
    {LOOKS.map(([id, name]) => {
      const colors = id === 'classic' ? (scheme === 'light' ? lightColors : darkColors) : LOOK_THEMES[id][scheme];
      const key = keyLook(id, colors, scheme);
      const back = isNewLook(id) ? `linear-gradient(135deg, ${DESIGNS[id][scheme][7]}, ${DESIGNS[id][scheme][8]})` : colors.bg;
      return <button key={id} type="button" role="radio" aria-checked={value === id} className="look-card" title={isNewLook(id) ? DESIGNS[id].hint : name} onClick={() => onChange(id)}>
        <span className="look-shot" style={{ background: back }}>
          {[0, 1, 2].map((order) => <i key={order} style={{ width: 24, height: 24, borderRadius: Math.min(12, key.radius / 2.2), border: `${Math.min(2, key.borderWidth)}px solid ${key.border}`, background: key.iconOnly ? colors.accent : tileAt(key.tiles, order)?.[0] ?? key.bg, boxShadow: key.shadow }} />)}
        </span>
        {name}
      </button>;
    })}
  </div>;
}
