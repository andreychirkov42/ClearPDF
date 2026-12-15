import { Activity, useCallback, useEffect, useInsertionEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Moon, Sun, ArrowUpRight, FileText, FolderOpen, LockKeyhole, Plus, Redo2, Undo2, X } from "lucide-react";
import type { SessionInfo } from "../shared/contracts";
import { MarkerProvider } from "./features/document/Annotations";
import { SaveButton } from "./features/document/SaveButton";
import { InlineEditor } from "./features/document/InlineEditor";
import { Workspace } from "./features/document/Workspace";
import { useDocument } from "./features/document/useDocument";
import { DocumentToolbar, Navigation, PageActions } from "./features/document/DocumentToolbar";
import { Sidebar } from "./features/document/Sidebar";

import "./tabs.css";

interface Tab {
  key: string;
  doc: SessionInfo;
  draft: boolean;
}

const MESSAGE_MS = 3200;

function useTabs() {
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [active, select] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, show] = useState("");
  useEffect(() => window.clearPdf?.onInterruption(id => {
    setTabs(prev => prev.map(item => item.doc.id === id
      ? { ...item, doc: { ...item.doc, canUndo: false, canRedo: false } } : item));
  }), []);
  useEffect(() => window.clearPdf?.onCopySaved(name => show("Копия сохранена — " + name)), []);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => show(""), MESSAGE_MS);
    return () => clearTimeout(timer);
  }, [notice]);
  async function change(tab?: Tab) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (!tab) {
        const result = await window.clearPdf!.openDocuments();
        if (!result.ok) return setError(result.error);
        const opened = result.value.map(doc => ({ key: doc.id, doc, draft: false }));
        if (opened.length) {
          setTabs(previous => [...previous, ...opened]);
          select(opened.at(-1)!.key);
        }
        return;
      }
      const result = await window.clearPdf!.closeDocument(tab.doc.id);
      if (!result.ok) return setError(result.error);
      if (!result.value) return;
      const index = tabs.findIndex(item => item.key === tab.key);
      setTabs(previous => previous.filter(item => item.key !== tab.key));
      if (active === tab.key) select(tabs[index + 1]?.key ?? tabs[index - 1]?.key ?? "");
    } catch {
      setError("Не удалось выполнить действие. Повторите попытку.");
    } finally { setBusy(false); }
  }
  return { tabs, setTabs, active, select, busy, error, setError, notice, open: () => change(), close: change };
}

type Tabs = ReturnType<typeof useTabs>;

function useTabKeys(group: Tabs) {
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (!event.ctrlKey || event.altKey || group.busy || document.querySelector("dialog[open]")) return;
      const { tabs, active, select, open, close } = group;
      const index = tabs.findIndex(tab => tab.key === active);
      if (event.code === "KeyO") void open();
      else if (index >= 0 && event.code === "KeyW") void close(tabs[index]);
      else if (index >= 0 && event.code === "Tab") {
        select(tabs[(index + (event.shiftKey ? -1 : 1) + tabs.length) % tabs.length].key);
      } else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [group]);
}

export function App() {
  const group = useTabs();
  useTabKeys(group);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [controls, setControls] = useState<HTMLDivElement | null>(null);
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    try { return localStorage.getItem("clearpdf-theme") === "light" ? "light" : "dark"; }
    catch { return "dark"; }
  });
  useEffect(() => {
    window.clearPdf?.themeChanged(theme);
    try { localStorage.setItem("clearpdf-theme", theme); }
    catch { group.setError("Не удалось запомнить тему. Выбранные цвета сохранятся до закрытия окна."); }
  }, [theme, group.setError]);
  const isDark = theme === "dark";
  const label = isDark ? "Светлая тема" : "Тёмная тема";
  return <MarkerProvider><div className="application" data-theme={theme}>
    <header>
      <div className="brand"><div className="logo"><FileText /></div>Clear<span>PDF</span></div>
      {group.tabs.length ? <TabBar {...group} /> : <div className="local"><LockKeyhole />Файлы остаются на компьютере</div>}
      <div ref={setControls} className="header-controls" />
      <button title={label} aria-label={label} onClick={() => setTheme(isDark ? "light" : "dark")}>
        {isDark ? <Sun /> : <Moon />}
      </button>
    </header>
    {group.error && <ErrorBar error={group.error} clear={() => group.setError(null)} />}
    {!group.tabs.length && <Welcome open={group.open} busy={group.busy} />}
    <div className="tab-host" ref={setHost} />
    {host && controls && group.tabs.map(tab =>
      <TabPanel key={tab.key} {...{ group, tab, host, controls }} />)}
    {group.notice && <div className="save-notice" role="status">{group.notice}</div>}
  </div></MarkerProvider>;
}

function TabBar({ active, tabs, select, close, open, busy }: Tabs) {
  const strip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    strip.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [active, tabs.length]);
  return <>
    <div className="tabs" role="tablist" aria-label="Документы" ref={strip}
      onWheel={e => { if (e.deltaY) e.currentTarget.scrollLeft += e.deltaY; }}>
      {tabs.map(({ key, doc, draft }, index) => <div className="tab" key={key} data-active={key === active}>
        <button role="tab" aria-selected={key === active} aria-label={doc.name} title={doc.name}
          onClick={() => select(key)} onAuxClick={e => { if (e.button === 1) void close(tabs[index]); }}>
          {doc.isReadOnly ? <LockKeyhole aria-label="Только просмотр" /> : <FileText />}
          <span className={key === active ? "document-title" : "tab-label"}>{doc.name}</span>
          {(doc.isDirty || draft) && <i className="dirty" title="Есть несохранённые изменения" aria-label="Документ изменён" />}
        </button>
        <button className="tab-close" disabled={busy} title="Закрыть вкладку · Ctrl+W" aria-label={"Закрыть " + doc.name}
          onClick={() => close(tabs[index])}><X /></button>
      </div>)}
    </div>
    <button className="tab-add" onClick={open} disabled={busy} title="Открыть PDF · Ctrl+O" aria-label="Открыть PDF"><Plus /></button>
    <div className="spacer" />
  </>;
}

interface PanelProps { group: Tabs; tab: Tab; host: HTMLElement; controls: HTMLElement }

// Keep the page DOM (including the draft's textarea and canvas) but suspend inactive effects.
function TabPanel(props: PanelProps) {
  const [container] = useState(() => document.createElement("div"));
  const active = props.group.active === props.tab.key;
  useInsertionEffect(() => {
    if (!active) return;
    container.className = "tab-host";
    props.host.append(container);
    return () => container.remove();
  }, [active, container, props.host]);
  return createPortal(<Activity mode={active ? "visible" : "hidden"}>
    <DocumentView {...props} />
  </Activity>, container);
}

function DocumentView({ group, tab, controls }: PanelProps) {
  const { setTabs } = group;
  const setDirty = useCallback((draft: boolean) => {
    setTabs(prev => prev.map(item => item.key === tab.key ? { ...item, draft } : item));
  }, [setTabs, tab.key]);
  const v = useDocument(tab.doc, group.open, doc => {
    setTabs(prev => prev.map(item => item.key === tab.key ? { ...item, doc, draft: false } : item));
  });
  const [saveHost, setSaveHost] = useState<HTMLDivElement | null>(null);
  const [isPanel, showPanel] = useState(true);
  const doc = v.document;
  const locked = v.isBusy || !!v.draft;
  return <>
    {group.active === tab.key && createPortal(<>
      <button onClick={() => v.history("undo")} disabled={locked || !doc.canUndo} aria-label="Отменить"
        title="Отменить · Ctrl+Z"><Undo2 /></button>
      <button onClick={() => v.history("redo")} disabled={locked || !doc.canRedo} aria-label="Повторить"
        title="Повторить · Ctrl+Y"><Redo2 /></button>
      <div className="divider" />
      <div ref={setSaveHost} className="save-slot">
        {!v.draft && <SaveButton disabled={v.isBusy || doc.isReadOnly} save={v.save} />}
      </div>
    </>, controls)}
    {v.draft ? <InlineEditor saveHost={saveHost} viewer={v} draft={v.draft} dirtyChanged={setDirty} /> :
      <DocumentToolbar viewer={v} isPanel={isPanel} toggle={() => showPanel(!isPanel)} />}
    {v.error && <ErrorBar error={v.error} clear={() => v.setError(null)} />}
    <div className="body">
      {isPanel && <Sidebar viewer={v} />}
      <Workspace viewer={v} />
    </div>
    <footer inert={!!v.draft}>
      <div>{formatSize(doc.fileSize)}{!isPanel && <PageActions viewer={v} />}</div>
      <Navigation viewer={v} />
      <span>{doc.isReadOnly ? "Только просмотр" : ""}</span>
    </footer>
  </>;
}

function ErrorBar({ error, clear }: { error: string; clear: () => void }) {
  return <div className="error" role="alert">{error}
    <button onClick={clear} aria-label="Закрыть сообщение"><X /></button>
  </div>;
}

function Welcome({ open, busy }: { open: () => void; busy: boolean }) {
  return <main className="welcome">
    <section>
      <div className="illustration" aria-hidden="true">
        <div className="back-paper" /><div className="paper"><b>PDF</b><i/><i/><i/><i/></div>
        <div className="pencil"><div /></div>
      </div>
      <h1>Откройте документ</h1>
      <p>Меняйте текст и изображения, оставляйте заметки<br />и собирайте страницы из нескольких PDF.</p>
      <button className="primary" onClick={open} disabled={busy} aria-label="Открыть PDF">
        <FolderOpen />{busy ? "Открываю…" : "Открыть PDF"}<ArrowUpRight />
      </button>
      <div className="shortcut"><kbd>Ctrl</kbd> + <kbd>O</kbd></div>
    </section>
  </main>;
}

function formatSize(bytes: number) {
  const kibibyte = 1024;
  const mebibyte = kibibyte ** 2;
  if (bytes < kibibyte) return bytes + " Б";
  if (bytes < mebibyte) return Math.round(bytes / kibibyte) + " КБ";
  return (bytes / mebibyte).toFixed(2) + " МБ";
}
