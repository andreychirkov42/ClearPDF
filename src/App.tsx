import { useLayoutEffect, useRef, useState } from "react";
import { ArrowUpRight, FileText, FolderOpen, LockKeyhole, Redo2, Save, Undo2, X } from "lucide-react";
import { TextEditor } from "./features/document/TextEditor";
import { useDocument, type Viewer } from "./features/document/useDocument";
import { PageCanvas } from "./features/document/PageCanvas";
import { DocumentToolbar, Navigation, PageActions } from "./features/document/DocumentToolbar";
import { DrawLayer, Notes } from "./features/document/Annotations";
import { Sidebar } from "./features/document/Sidebar";
import { Search } from "./features/document/Search";

export function App() {
  const v = useDocument();
  const [isPanel, showPanel] = useState(true);
  return <div className="application">
    <Header viewer={v} />
    <DocumentToolbar viewer={v} isPanel={isPanel} toggle={() => showPanel(!isPanel)} />
    {v.error && <div className="error" role="alert">{v.error}
      <button onClick={() => v.setError(null)} aria-label="Закрыть сообщение"><X /></button></div>}
    {!v.document ? <Welcome viewer={v} /> : <>
      <div className="body">
        {isPanel && <Sidebar viewer={v} />}
        <Workspace viewer={v} />
      </div>
      <footer>
        <div>{formatSize(v.document.fileSize)}{!isPanel && <PageActions viewer={v} />}</div>
        <Navigation viewer={v} />
        <span>{v.document.isReadOnly ? "Только просмотр" : hints[v.tool]}</span>
      </footer>
    </>}
  </div>;
}

const hints = {
  view: "Локальный файл", text: "Выберите фрагмент текста", image: "Выберите изображение",
  note: "Щёлкните в нужном месте", highlight: "Выделите область мышью", search: "Enter — далее",
};

function Header({ viewer: v }: { viewer: Viewer }) {
  const doc = v.document;
  return <header>
    <div className="brand"><div className="logo"><FileText /></div>Clear<span>PDF</span></div>
    {doc && <>
      <div className="divider" />
      <button onClick={v.open} disabled={v.isBusy} title="Открыть PDF · Ctrl+O" aria-label="Открыть PDF"><FolderOpen /></button>
      <div className="document-title" title={doc.name}>{doc.name}</div>
      {doc.isDirty && <span className="dirty" title="Есть несохранённые изменения">Изменён</span>}
      <div className="spacer" />
      <button onClick={() => v.history("undo")} disabled={v.isBusy || !doc.canUndo} aria-label="Отменить"
        title="Отменить · Ctrl+Z"><Undo2 /></button>
      <button onClick={() => v.history("redo")} disabled={v.isBusy || !doc.canRedo} aria-label="Повторить"
        title="Повторить · Ctrl+Y"><Redo2 /></button>
      <button className="primary" aria-label="Сохранить PDF" title="Сохранить под новым именем · Ctrl+S"
        onClick={v.save} disabled={v.isBusy || doc.isReadOnly}><Save />Сохранить копию</button>
    </>}
    {!doc && <div className="local"><LockKeyhole />Файлы остаются на компьютере</div>}
  </header>;
}

function Workspace({ viewer: v }: { viewer: Viewer }) {
  const workspace = useRef<HTMLElement>(null);
  const id = v.document!.id;
  const frame = v.frame?.documentId === id && v.frame.pageIndex === v.pageIndex ? v.frame : null;
  useLayoutEffect(() => { workspace.current?.scrollTo(0, 0); }, [v.pageIndex]);
  return <main className="workspace" ref={workspace} aria-busy={v.isBusy}>
    {v.isBusy && <div className="progress" role="status">Обработка…</div>}
    <div className="page-wrap">
      <div className="page-sheet">
        {frame && <>
          <PageCanvas frame={frame} cssWidth={v.cssWidth} />
          <div className="layer" key={id + ":" + v.pageIndex + ":" + v.tool}>
            {v.tool === "view" && <Notes viewer={v} />}
            {(v.tool === "text" || v.tool === "image") && <TextEditor viewer={v} />}
            {(v.tool === "note" || v.tool === "highlight") && <DrawLayer viewer={v} />}
          </div>
        </>}
        {v.tool === "search" && <Search key={id} viewer={v} />}
      </div>
    </div>
  </main>;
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
