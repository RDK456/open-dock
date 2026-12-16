import { useEffect, useRef, useState } from "react";

export type PaletteItem = { label: string; hint: string; run: () => void };

/** Ctrl+K: type a few letters, press Enter, land on the screen or setting. */
export function CommandPalette({ items }: { items: () => PaletteItem[] }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setQuery("");
        setIndex(0);
        setOpen((now) => !now);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal();
    if (!open) dialog.current?.close();
  }, [open]);
  if (!open) return null;

  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = items().filter((item) => words.every((word) => `${item.label} ${item.hint}`.toLowerCase().includes(word))).slice(0, 12);
  const pick = (item?: PaletteItem) => { if (!item) return; setOpen(false); item.run(); };
  return <dialog ref={dialog} className="command-palette" aria-label="Search Open Dock" onClose={() => setOpen(false)}>
    <input autoFocus value={query} placeholder="Search screens and settings" aria-label="Search screens and settings"
      onChange={(event) => { setQuery(event.target.value); setIndex(0); }}
      onKeyDown={(event) => {
        if (event.key === "ArrowDown") { event.preventDefault(); setIndex(Math.min(found.length - 1, index + 1)); }
        if (event.key === "ArrowUp") { event.preventDefault(); setIndex(Math.max(0, index - 1)); }
        if (event.key === "Enter") { event.preventDefault(); pick(found[index]); }
      }} />
    <ul>
      {found.map((item, at) => <li key={item.hint + item.label}>
        <button type="button" className={at === index ? "active" : ""} onClick={() => pick(item)}>{item.label}<small>{item.hint}</small></button>
      </li>)}
      {!found.length ? <li className="empty">Nothing matches.</li> : null}
    </ul>
  </dialog>;
}
