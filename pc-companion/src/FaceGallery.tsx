import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, LayoutGrid, Search, X } from 'lucide-react';
import { darkColors, finishColors, finishTile, lightColors, lookFinish, WIDGET_FINISHES } from './phone-colors';
import { PanelSection } from './SettingsPanel';
import { useLook, useTheme } from './theme';

export type Design = [id: string, name: string, detail: string];

/** Draws its children in a finish's colours, the way the phone's tile would. Without a finish it adds nothing. */
export function FinishFrame({ finish, children }: { finish?: string; children: ReactNode }) {
  const base = useTheme() === 'light' ? lightColors : darkColors;
  const worn = lookFinish(useLook(), finish);
  const tile = finishTile(worn, base);
  if (!tile) return <>{children}</>;
  const c = finishColors(worn, base);
  const style = { ...tile, borderStyle: 'solid', color: c.text, '--foreground': c.text, '--muted': c.muted, '--subtle': c.faint, '--accent': c.accent, '--card': c.panel, '--card-raised': c.panelRaised, '--border': c.border, '--z700': c.borderStrong, '--z800': c.pressed, '--z850': c.panelRaised, '--z900': c.panelRaised, '--z940': c.panel, '--z955': c.panel } as unknown as CSSProperties;
  return <div className="finish-frame" data-finish={worn} style={style}>{children}</div>;
}

type Props = {
  title: string;
  designs: Design[];
  design: string;
  finish?: string;
  /** False for widgets that always use their own colours. */
  finishable: boolean;
  block: { width: number; height: number };
  busy: boolean;
  render: (design: string, finish?: string) => ReactNode;
  onChoose: (design: string, finish?: string) => void;
};

/** The settings panel's "Faces" block: what the widget looks like now, and the gallery of the rest. */
export function FaceSection(props: Props) {
  const [open, setOpen] = useState(false);
  const name = props.designs.find(([id]) => id === props.design)?.[1] ?? props.designs[0][1];
  const finishName = WIDGET_FINISHES.find(([id]) => id === (props.finish ?? 'default'))?.[1];
  return <>
    {/* The pet's settings have their own preview, one you can touch. */}
    {props.finishable ? <div className="panel-preview">{props.render(props.design, props.finish)}</div> : null}
    <PanelSection title="Face">
      <div className="panel-tile">
        <div><strong>{name}</strong><small>{props.finishable ? finishName : `${props.designs.length} faces`}</small></div>
        <button type="button" className="secondary-button" disabled={props.busy} onClick={() => setOpen(true)}><LayoutGrid size={14} /> Browse faces</button>
      </div>
    </PanelSection>
    {open ? createPortal(<FaceBrowser {...props} onClose={() => setOpen(false)} onChoose={(design, finish) => { props.onChoose(design, finish); setOpen(false); }} />, document.body) : null}
  </>;
}

function FaceBrowser({ title, designs, design, finish, finishable, block, render, onChoose, onClose }: Props & { onClose: () => void }) {
  const [choice, setChoice] = useState({ design, finish: finish ?? 'default' });
  const [query, setQuery] = useState('');
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const saved = (id: string) => (id === 'default' ? undefined : id);
  // One design: the finishes are the faces. Several: pick a finish above, and every design is drawn in it.
  const single = finishable && designs.length === 1;
  const text = query.trim().toLowerCase();
  const tiles = (single ? WIDGET_FINISHES.map(([id, name]) => ({ key: id, name, design: designs[0][0], finish: id, detail: '' }))
    : designs.map(([id, name, detail]) => ({ key: id, name, design: id, finish: choice.finish, detail })))
    .filter((tile) => `${tile.name} ${tile.detail}`.toLowerCase().includes(text));
  const selected = (tile: { design: string; finish: string }) => (single ? tile.finish === choice.finish : tile.design === choice.design);
  const tileHeight = Math.min(170, Math.max(80, 220 * block.height / block.width));
  return <div className="clock-browser-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="clock-browser" role="dialog" aria-modal="true" aria-label={`Choose a face for ${title}`}>
      <header>
        <div><h2>{title} faces</h2><p>Sample content at this widget's size on your phone ({Math.round(block.width)} × {Math.round(block.height)}).</p></div>
        <button type="button" className="icon-button" aria-label="Close" onClick={onClose}><X size={16} /></button>
      </header>
      <div className="clock-browser-tools">
        {finishable && !single ? <div className="page-switcher face-finishes" role="group" aria-label="Finish">
          {WIDGET_FINISHES.map(([id, name]) => <button key={id} type="button" className={`transport-tab ${choice.finish === id ? 'selected' : ''}`} aria-pressed={choice.finish === id} onClick={() => setChoice({ ...choice, finish: id })}>{name}</button>)}
        </div> : <span />}
        {tiles.length > 8 || query ? <label className="clock-browser-search"><Search size={14} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search faces" aria-label="Search faces" /></label> : null}
      </div>
      <div className="clock-browser-grid">
        {tiles.map((tile) => <button key={tile.key} type="button" className={`clock-browser-tile ${selected(tile) ? 'selected' : ''}`} aria-pressed={selected(tile)} title={tile.detail || undefined} onClick={() => setChoice({ design: tile.design, finish: tile.finish })} onDoubleClick={() => onChoose(tile.design, saved(tile.finish))}>
          <span className="clock-browser-preview face-preview" style={{ height: tileHeight }}>{render(tile.design, saved(tile.finish))}</span>
          <span className="clock-browser-name"><strong>{tile.name}</strong>{selected(tile) ? <Check size={14} /> : null}</span>
        </button>)}
        {!tiles.length ? <p className="clock-browser-empty">No faces match “{query}”.</p> : null}
      </div>
      <footer>
        <span>{designs.find(([id]) => id === choice.design)?.[2]}</span>
        <div><button type="button" className="secondary-button" onClick={onClose}>Cancel</button><button type="button" className="primary-button" onClick={() => onChoose(choice.design, saved(choice.finish))}>Use face</button></div>
      </footer>
    </div>
  </div>;
}
