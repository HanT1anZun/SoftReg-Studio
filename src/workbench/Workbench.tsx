import { useEffect, useRef, useState } from "react";
import { Dialog, EvidencePicker, ExportPanel, ProjectPicker } from "./Dialogs";
import { BrandMark, Icon, type IconName } from "./Icons";
import { Editors } from "./Editors";
import { Preview } from "./Preview";
import { Welcome } from "./Welcome";
import { changes, checkKind, folderName, stages, type Check, type ProjectView, type Stage, type ViewId } from "./types";
import { useWorkbench } from "./useWorkbench";
import "./workbench.css";

const views: { id: ViewId; label: string; icon: IconName; description: string }[] = [
  { id: "basics", label: "基础信息", icon: "grid", description: "核对软件身份信息，整理项目的业务用途和功能。" },
  { id: "manual", label: "操作手册", icon: "book", description: "编辑操作步骤，选择并核对配套截图。" },
  { id: "code", label: "源代码材料", icon: "code", description: "从项目源码中选择用于登记的文件。" },
  { id: "application", label: "登记申请表", icon: "form", description: "逐项核对申请字段，补全登记所需信息。" },
  { id: "preflight", label: "材料预检", icon: "shield", description: "核对各项确认记录，检查材料能否导出。" },
];

function initialTheme() {
  try {
    const theme = window.localStorage.getItem("softreg.appearance");
    if (theme === "dark" || theme === "light") return theme;
  } catch { /* Storage is optional. */ }
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function Navigation({ view, onView, confirmations }: {
  view: ViewId; onView: (next: ViewId) => void; confirmations: Record<string, boolean>;
}) {
  return <nav className="sr-nav" aria-label="申报材料">
    {views.map(({ id, label, icon }, i) => {
      const done = confirmations[stages[i].id];
      return <button key={id} className={id === view ? "sr-active" : ""} aria-current={id === view ? "page" : undefined}
        aria-label={label} aria-description={done ? `${stages[i].label}已确认` : undefined}
        onClick={() => onView(id)} title={done ? `${label}，${stages[i].label}已确认` : label}>
        <Icon name={icon} /><span>{label}</span>
        {done ? <span className="sr-nav-check" aria-label="已确认"><Icon name="check" size={14} /></span> :
          <small aria-hidden="true">{String(i + 1).padStart(2, "0")}</small>}
      </button>;
    })}
  </nav>;
}

function Preflight({ checks, project, onView, onRun, onConfirm, busy }: {
  checks: Check[] | null; project: ProjectView; onView: (view: ViewId) => void;
  onRun: () => void; onConfirm: () => void; busy: boolean;
}) {
  const outcomes = checks?.map(check => checkKind(check.status));
  return <div className="sr-review">
    <section className="sr-box">
      <div className="sr-box-head"><h2>材料确认记录</h2><span>共 {stages.length} 项</span></div>
      <ul className="sr-stage-list">{stages.map(stage => <li key={stage.id}>
        <span className={project.confirmations[stage.id] ? "sr-stage-dot sr-done" : "sr-stage-dot"}>
          {project.confirmations[stage.id] && <Icon name="check" size={11} />}
        </span>
        <span>{stage.label}</span><small>{project.confirmations[stage.id] ? "已确认" : "待确认"}</small>
        {stage.id === "markdown" ? <button className="sr-link-button" disabled={busy || project.confirmations.markdown} onClick={onConfirm}>确认终稿</button> :
          <button className="sr-link-button" onClick={() => onView(stage.view)} aria-label={`核对${stage.label}`}>核对<Icon name="arrow" size={13} /></button>}
      </li>)}</ul>
    </section>
    <section className="sr-box">
      <div className="sr-box-head"><h2>预检结果</h2><button className="sr-button" onClick={onRun} disabled={busy}><Icon name="refresh" size={15} />{checks ? "重新预检" : "运行预检"}</button></div>
      {outcomes && <div className="sr-metrics">{[["通过", outcomes.filter(s => s === "pass").length],
        ["提醒", outcomes.filter(s => s === "warn").length], ["待处理", outcomes.filter(s => s === "fail" || s === "unknown").length]].map(([label, count]) =>
          <div key={label}><strong>{count}</strong><span>{label}</span></div>)}</div>}
      {checks?.length ? <ul className="sr-checks">{checks.map((item, index) => {
        const kind = checkKind(item.status);
        return <li key={index}><span className={`sr-check-status sr-${kind}`}>{{ pass: "通过", warn: "提醒", fail: "未通过", unknown: item.status }[kind]}</span>
          <div><strong>{item.name}</strong><p>{item.detail}</p></div></li>;
      })}</ul> : <p className="sr-box-copy">{checks ? "此次预检未返回检查项。" : "运行预检，查看当前项目的字段、选材和终稿检查结果。"}</p>}
    </section>
  </div>;
}

export default function Workbench({ onSettings }: { onSettings: () => void }) {
  const [view, setView] = useState<ViewId>("basics");
  const [pane, setPane] = useState<"editor" | "paper">("editor");
  const [drawer, setDrawer] = useState(false);
  const [theme, setTheme] = useState(initialTheme);
  const root = useRef<HTMLDivElement>(null);
  const controller = useWorkbench(() => { setView("basics"); setPane("editor"); setDrawer(false); });
  const { session, busy, notice, panel, dirty } = controller;
  const current = views.find(item => item.id === view)!;
  const { project, draft } = session || {};
  const confirmations = { ...project?.confirmations };
  if (dirty && project && draft) {
    const patch = changes(project, draft);
    confirmations.markdown = false;
    const affected: (keyof typeof patch & string)[] = ["fields", "selectedFiles", "business", "screenshotMethod"];
    const stagesByKey: Record<string, Stage> = { fields: "application-fields", selectedFiles: "code-selection", business: "business", screenshotMethod: "screenshot-method" };
    for (const key of affected) if (key in patch) confirmations[stagesByKey[key]] = false;
    if ("business" in patch) confirmations["application-fields"] = false;
    if (patch.fields && "软件全称" in patch.fields) confirmations.business = false;
    if (patch.fields && ("软件全称" in patch.fields || "版本号" in patch.fields)) confirmations["code-selection"] = false;
    if ("codeLinesPerPage" in patch) {
      confirmations["code-selection"] = false;
      confirmations["application-fields"] = false;
    }
  }
  const completed = stages.filter(stage => confirmations[stage.id]).length;
  function go(next: ViewId) { setView(next); setPane("editor"); setDrawer(false); if (notice?.kind === "info") controller.setNotice(null); }
  function toggleTheme() {
    const next = theme === "light" ? "dark" : "light";
    setTheme(next);
    try { window.localStorage.setItem("softreg.appearance", next); } catch { /* Session theme still applies. */ }
  }
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s" && root.current?.getClientRects().length && project) {
        event.preventDefault();
        if (!busy && !panel && !drawer && !root.current?.querySelector("dialog[open]")) void controller.save();
      }
    };
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (dirty) { event.preventDefault(); event.returnValue = true; }
    };
    window.addEventListener("keydown", keydown);
    window.addEventListener("beforeunload", beforeUnload);
    return () => { window.removeEventListener("keydown", keydown); window.removeEventListener("beforeunload", beforeUnload); };
  }, [controller.save, dirty, busy, panel, drawer, project]);
  const modalError = notice?.kind === "error" ? notice.text : undefined;

  return <div ref={root} className="sr-app" data-theme={theme} data-pane={pane}>
    <header className="sr-topbar">
      {project && <button className="sr-icon-button sr-menu" aria-label="打开材料导航" onClick={() => setDrawer(true)}><Icon name="menu" /></button>}
      <div className="sr-brand"><BrandMark /><strong>SoftReg <span>Studio</span></strong></div>
      {project && <button className="sr-project-switch" title={project.path} aria-label={`切换项目，当前为 ${folderName(project.path)}`}
        disabled={busy} onClick={() => controller.showPanel("projects")}><Icon name="folder" size={16}/><span>{folderName(project.path)}</span><Icon name="chevron" size={14}/></button>}
      <div className="sr-top-actions">
        <button className="sr-icon-button" title={theme === "light" ? "切换到暗色模式" : "切换到浅色模式"} aria-label={theme === "light" ? "切换到暗色模式" : "切换到浅色模式"} onClick={toggleTheme}>
          <Icon name={theme === "light" ? "moon" : "sun"}/></button>
        <button className="sr-settings" title="模型设置" aria-label="模型设置" disabled={busy} onClick={() => controller.openSettings(onSettings)}><Icon name="settings"/><span>模型设置</span></button>
        {project && <button className="sr-button sr-primary sr-export" disabled={busy} title="导出材料包" aria-label="导出材料包" onClick={controller.prepareExport}><Icon name="export" size={16}/><span>导出材料包</span></button>}
      </div>
    </header>
    {project && draft ? <div className="sr-workspace">
      <aside className="sr-sidebar">
        <div className="sr-nav-label">申报材料</div><Navigation view={view} onView={go} confirmations={confirmations}/>
        <div className="sr-progress"><div><strong>材料确认进度</strong><span>{completed} / {stages.length}</span></div>
          <progress value={completed} max={stages.length} aria-label="材料确认进度"/><button className="sr-link-button" onClick={() => go("preflight")}>查看确认记录<Icon name="arrow" size={13}/></button></div>
      </aside>
      <div className="sr-pane-switch" role="group" aria-label="工作区视图">
        <span>{current.label}</span><button aria-pressed={pane === "editor"} onClick={() => setPane("editor")}>编辑区</button>
        <button aria-pressed={pane === "paper"} onClick={() => setPane("paper")}>纸张预览</button></div>
      <main className="sr-editor" key={project.path + ":" + view} aria-label={current.label}>
        <div className="sr-view-head"><div><h1>{current.label}</h1><p>{current.description}</p></div>
          <button className="sr-icon-button" title="重新读取材料" aria-label="重新读取材料" disabled={busy} onClick={controller.refresh}><Icon name="refresh" size={17}/></button></div>
        <div className="sr-save-bar" role="status">
          <span className={dirty ? "sr-changed" : "sr-saved"}><i aria-hidden="true"/>{controller.operation || (dirty ? "有未保存的修改" : "已与项目同步")}</span>
          {dirty && <><button className="sr-link-button" disabled={busy} onClick={() => controller.showPanel("discard")}>撤销修改</button>
            <button className="sr-button" disabled={busy} onClick={controller.save}>保存修改</button></>}
        </div>
        {view === "preflight" ? <Preflight checks={controller.checks} project={{ ...project, confirmations }} busy={busy} onView={go}
          onRun={controller.preflight} onConfirm={() => controller.confirm("markdown")}/> :
          <fieldset className="sr-edit-group" disabled={busy}>
            <Editors key={project.path} view={view} project={{ ...project, confirmations }} draft={draft} onChange={controller.change}
              onSave={controller.save} onConfirm={controller.confirm} onEvidence={controller.pickEvidence} onScreenshots={controller.screenshots} busy={busy}/>
          </fieldset>}
      </main>
      <div className="sr-preview-pane"><Preview view={view} project={project} draft={draft} checks={controller.checks}/></div>
    </div> : <Welcome recent={controller.recent} loading={controller.loadingRecent} busy={busy} onOpen={() => controller.open()} onResume={controller.open}/>}
    {busy && !project && <div className="sr-feedback" role="status">{controller.operation}中…</div>}
    {notice && !panel && <div className={`sr-feedback sr-${notice.kind}`} role={notice.kind === "error" ? "alert" : "status"}>
      <Icon name={notice.kind === "error" ? "alert" : "check"}/><span>{notice.text}</span>
      <button className="sr-icon-button" aria-label="关闭提示" onClick={() => controller.setNotice(null)}><Icon name="close" size={15}/></button>
    </div>}
    {drawer && <Dialog title="申报材料" busy={false} onClose={() => setDrawer(false)}><Navigation view={view} onView={go} confirmations={confirmations}/></Dialog>}
    {panel === "projects" && <Dialog title="切换项目" busy={busy} error={modalError} onClose={controller.closePanel}>
      <ProjectPicker recent={controller.recent} active={project?.path} busy={busy} dirty={dirty} onOpen={() => controller.open()} onResume={controller.open}/></Dialog>}
    {panel === "evidence" && <Dialog title="选择模型分析证据" busy={busy} error={modalError} onClose={controller.closePanel}>
      <EvidencePicker key={controller.evidenceVersion} evidence={controller.evidence} provider={controller.provider} busy={busy} onRetry={controller.pickEvidence} onAnalyze={controller.analyze}
        onSettings={() => controller.openSettings(onSettings)}/>
      {busy && <div className="sr-dialog-progress" role="status">{controller.operation}中…</div>}</Dialog>}
    {panel === "export" && <Dialog title={controller.receipt ? "材料包已导出" : "确认导出材料包"} busy={busy} error={modalError} onClose={controller.closePanel}>
      {modalError?.includes("页") && <div className="sr-export-recovery">
        <button className="sr-link-button" onClick={() => { controller.closePanel(); go("code"); }}>校准选材行数</button>
        <button className="sr-link-button" onClick={() => { controller.closePanel(); go("application"); }}>核对申请表页数</button>
      </div>}
      <ExportPanel checks={controller.checks} receipt={controller.receipt} projectPath={project?.path || ""} declaredPages={project?.fields["页数"]} busy={busy} onExport={controller.exportFiles}
        onPreflight={() => { controller.closePanel(); go("preflight"); }} onClose={controller.closePanel}/>
      {busy && <div className="sr-dialog-progress" role="status">{controller.operation}中…</div>}</Dialog>}
    {panel === "discard" && <Dialog title="撤销未保存的修改？" busy={busy} onClose={controller.closePanel}>
      <p className="sr-dialog-intro">本项目各视图的编辑内容将恢复到上次保存的版本。</p>
      <footer className="sr-dialog-foot"><button className="sr-button" onClick={controller.closePanel}>继续编辑</button>
        <button className="sr-button sr-primary" onClick={controller.discard}>确认撤销</button></footer></Dialog>}
  </div>;
}
