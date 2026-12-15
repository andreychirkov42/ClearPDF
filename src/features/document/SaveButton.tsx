import { useEffect, useRef, useState } from "react";
import { ChevronDown, Copy, Save, FilePenLine } from "lucide-react";
import type { SaveMode } from "../../../shared/contracts";

interface Props {
  disabled: boolean;
  save: (mode: SaveMode) => void;
}

export function SaveButton({ disabled, save }: Props) {
  const [open, toggle] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    function outside(e: PointerEvent) {
      if (!ref.current?.contains(e.target as Node)) toggle(false);
    }
    function key(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      toggle(false);
      ref.current?.querySelector<HTMLButtonElement>("[aria-haspopup]")?.focus();
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key, true);
    };
  }, [open]);
  function choose(mode: SaveMode) {
    toggle(false);
    save(mode);
  }
  return <div ref={ref} className="save-options">
    <button className="primary" aria-label="Сохранить PDF"
      title="Сохранить как… · Ctrl+S" onClick={() => choose("as")} disabled={disabled}><Save /></button>
    <button className="primary" title="Варианты сохранения" aria-label="Варианты сохранения"
      aria-haspopup="menu" aria-expanded={open} onClick={() => toggle(!open)} disabled={disabled}><ChevronDown /></button>
    {open && <div role="menu" aria-label="Сохранение">
      <button role="menuitem" onClick={() => choose("as")}><FilePenLine />Сохранить как…</button>
      <button role="menuitem" onClick={() => choose("copy")}><Copy />Сохранить копию…</button>
    </div>}
  </div>;
}
