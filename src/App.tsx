import { useEffect, useState } from "react";
import { Moon, Sun, ArrowUpRight, FileText, FolderOpen, LockKeyhole, Redo2, Save, Undo2, X } from "lucide-react";
import { InlineEditor } from "./features/document/InlineEditor";
import { Workspace } from "./features/document/Workspace";
import { useDocument, type Viewer } from "./features/document/useDocument";
import { DocumentToolbar, Navigation, PageActions } from "./features/document/DocumentToolbar";
import { Sidebar } from "./features/document/Sidebar";

export function App() {
  const v = useDocument();
  const [saveHost, setSaveHost] = useState<HTMLDivElement | null>(null);
  const [isPanel, showPanel] = useState(true);
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    try { return localStorage.getItem("clearpdf-theme") === "light" ? "light" : "dark"; }
    catch { return "dark"; }
  });
  useEffect(() => {
    window.clearPdf?.themeChanged(theme);
    try { localStorage.setItem("clearpdf-theme", theme); }
    catch { v.setError("Не удалось запомнить тему. Выбранные цвета сохранятся до закрытия окна."); }
  }, [theme, v.setError]);
  const isDark = theme === "dark";
  const label = isDark ? "Светлая тема" : "Тёмная тема";
  return <div className="application" data-theme={theme}>
    <Header viewer={v} saveRef={setSaveHost}>
      <button title={label} aria-label={label} onClick={() => setTheme(isDark ? "light" : "dark")}>
        {isDark ? <Sun /> : <Moon />}
      </button>
    </Header>
    {v.draft ? <InlineEditor saveHost={saveHost} viewer={v} draft={v.draft} /> :
      <DocumentToolbar viewer={v} isPanel={isPanel} toggle={() => showPanel(!isPanel)} />}
    {v.error && <div className="error" role="alert">{v.error}
      <button onClick={() => v.setError(null)} aria-label="Закрыть сообщение"><X /></button></div>}
    {!v.document ? <Welcome viewer={v} /> : <>
      <div className="body">
        {isPanel && <Sidebar viewer={v} />}
        <Workspace viewer={v} />
      </div>
      <footer inert={!!v.draft}>
        <div>{formatSize(v.document.fileSize)}{!isPanel && <PageActions viewer={v} />}</div>
        <Navigation viewer={v} />
        <span>{v.draft ? draftHint(v.draft) : v.document.isReadOnly ? "Только просмотр" : hints[v.tool]}</span>
      </footer>
    </>}
  </div>;
}

function draftHint(draft: NonNullable<Viewer["draft"]>) {
  return draft.origin || draft.target?.style?.horizontal ? "Alt + ← / → · ширина строки" : "Esc · отменить ввод";
}

const hints = {
  insert: "Укажите место на странице", view: "Двойной щелчок · правка текста", text: "Щёлкните в тексте", image: "Выберите изображение",
  note: "Щёлкните в нужном месте", highlight: "Выделите область мышью", search: "Enter — далее",
};

function Header({ viewer: v, children, saveRef }: {
  viewer: Viewer; children: React.ReactNode; saveRef: React.Ref<HTMLDivElement>;
}) {
  const doc = v.document;
  const locked = v.isBusy || !!v.draft;
  return <header>
    <div className="brand"><div className="logo"><FileText /></div>Clear<span>PDF</span></div>
    {doc && <>
      <div className="divider" />
      <button onClick={v.open} disabled={locked} title="Открыть PDF · Ctrl+O" aria-label="Открыть PDF"><FolderOpen /></button>
      {doc.isReadOnly && <LockKeyhole className="read-only" aria-label="Только просмотр" />}
      <div className="document-title" title={doc.name}>{doc.name}</div>
      {doc.isDirty && <span className="dirty" title="Есть несохранённые изменения" aria-label="Документ изменён" />}
      <div className="spacer" />
      <button onClick={() => v.history("undo")} disabled={locked || !doc.canUndo} aria-label="Отменить"
        title="Отменить · Ctrl+Z"><Undo2 /></button>
      <button onClick={() => v.history("redo")} disabled={locked || !doc.canRedo} aria-label="Повторить"
        title="Повторить · Ctrl+Y"><Redo2 /></button>
      <div className="divider" />
      <div ref={saveRef} className="save-slot">
        {!v.draft && <button className="primary" aria-label="Сохранить PDF" title="Сохранить под новым именем · Ctrl+S"
          onClick={v.save} disabled={v.isBusy || doc.isReadOnly}><Save /><span>Сохранить копию</span></button>}
      </div>
    </>}
    {!doc && <div className="local"><LockKeyhole />Файлы остаются на компьютере</div>}
    {children}
  </header>;
}

function Welcome({ viewer: v }: { viewer: Viewer }) {
  return <main className="welcome">
    <section>
      <div className="illustration" aria-hidden="true">
        <div className="back-paper" /><div className="paper"><b>PDF</b><i/><i/><i/><i/></div>
        <div className="pencil"><div /></div>
      </div>
      <h1>Откройте документ</h1>
      <p>Меняйте текст и изображения, оставляйте заметки<br />и собирайте страницы из нескольких PDF.</p>
      <button className="primary" onClick={v.open} disabled={v.isBusy} aria-label="Открыть PDF">
        <FolderOpen />{v.isBusy ? "Открываю…" : "Открыть PDF"}<ArrowUpRight />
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
