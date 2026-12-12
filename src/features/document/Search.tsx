import { createPortal } from "react-dom";
import { useEffect, useRef, useState } from "react";
import { Search as Find, X } from "lucide-react";
import type { SearchHit } from "../../../shared/contracts";
import type { Viewer } from "./useDocument";
import { position } from "./TextEditor";

type Hit = { item: SearchHit; page: number };

export function Search({ viewer: v, active }: { viewer: Viewer; active: HTMLElement | null }) {
  const [query, setQuery] = useState("");
  const [message, setMessage] = useState("");
  const [hit, setHit] = useState<Hit | null>(null);
  const [isSearching, setSearching] = useState(false);
  const version = useRef(0);
  useEffect(() => () => { version.current++; }, []);
  const marker = useRef<HTMLDivElement>(null);
  const isMatch = hit?.page === v.pageIndex && active?.dataset.page === String(v.pageIndex + 1);
  useEffect(() => {
    if (isMatch) marker.current?.scrollIntoView({ block: "center", inline: "nearest" });
  }, [hit, isMatch, active]);

  async function find() {
    const term = query.trim();
    if (!term || isSearching) return;
    const token = ++version.current;
    setSearching(true);
    setMessage("Ищу…");
    try {
      const match = await nextHit(v, term, hit, () => token !== version.current);
      if (token !== version.current) return;
      setHit(match);
      setMessage(match ? "Стр. " + (match.page + 1) : "Нет совпадений");
      if (match) v.go(match.page);
    } catch {
      if (token === version.current) setMessage("Не удалось прочитать текст");
    } finally {
      if (token === version.current) setSearching(false);
    }
  }

  return <>
    <form className="search" onSubmit={e => { e.preventDefault(); void find(); }}>
      <Find />
      <input autoFocus maxLength={2048} aria-label="Найти в документе" value={query} placeholder="Найти в документе"
        onChange={e => { version.current++; setSearching(false); setHit(null); setMessage(""); setQuery(e.target.value); }} />
      <span>{message}</span>
      <button disabled={isSearching || !query.trim()}>Далее</button>
      <button type="button" aria-label="Закрыть поиск" onClick={() => v.setTool("view")}><X /></button>
    </form>
    {isMatch && active && createPortal(hit.item.boxes.map((box, i) =>
      <div key={i} className="mark match" ref={i === 0 ? marker : null} style={position(box)} />), active)}
  </>;
}

async function nextHit(v: Viewer, term: string, last: Hit | null, isCancelled: () => boolean) {
  const doc = v.document!;
  const previous = last?.page === v.pageIndex ? last.item.index + last.item.length : 0;
  for (let i = 0; i < doc.pageCount + Number(previous > 0); i++) {
    if (isCancelled()) return null;
    const page = (v.pageIndex + i) % doc.pageCount;
    const result = await window.clearPdf!.find(doc.id, page, term, i === 0 ? previous : 0);
    if (!result.ok) throw new Error(result.error);
    const item = result.value;
    if (item) return { page, item };
  }
  return null;
}
