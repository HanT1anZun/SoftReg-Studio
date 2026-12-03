import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Icon } from "./Icons";
import type { Provider } from "./evidence";
import { checkKind, folderName, type Check, type Evidence, type ExportReceipt } from "./types";

export function Dialog({ title, busy, onClose, children, error }: {
  title: string; busy: boolean; onClose: () => void; children: ReactNode; error?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return <dialog ref={ref} className="sr-dialog" aria-labelledby={titleId} onCancel={event => {
    event.preventDefault();
    if (!busy) onClose();
  }}>
    <header className="sr-dialog-head"><h2 id={titleId}>{title}</h2>
      <button type="button" className="sr-icon-button" onClick={onClose} disabled={busy} aria-label="关闭对话框"><Icon name="close" /></button>
    </header>
    {error && <div role="alert" className="sr-dialog-error"><Icon name="alert" />{error}</div>}
    {children}
  </dialog>;
}

export function EvidencePicker({ evidence, provider, busy, onAnalyze, onRetry, onSettings }: {
  evidence: Evidence[] | null; provider: Provider | null; busy: boolean; onAnalyze: (paths: string[]) => void;
  onRetry: () => void; onSettings: () => void;
}) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [query, setQuery] = useState("");
  const paths = (evidence || []).map(item => item.path).filter(path => selected.has(path));
  const visible = evidence?.filter(item => item.path.toLowerCase().includes(query.toLowerCase()));
  return <>
    <p className="sr-dialog-intro">展开文件可核对原文。点击分析后，所选文件的路径及以下片段将发送给此提供方。</p>
    {provider ? <dl className="sr-provider-details">
      <dt>提供方</dt><dd>{provider.name}</dd><dt>服务地址</dt><dd>{provider.baseUrl}</dd>
      <dt>模型</dt><dd>{provider.model}</dd>
    </dl> : null}
    {evidence !== null && (!provider || provider.status !== "connected") && <p className="sr-dialog-intro">
      {provider ? "默认提供方尚未通过连通性测试。" : "还没有默认模型提供方。"} <button className="sr-link-button" disabled={busy} onClick={onSettings}>打开模型设置</button></p>}
    {evidence && evidence.length > 0 && <label className="sr-filter"><Icon name="search" />
      <input type="search" aria-label="筛选证据文件" placeholder="按文件路径筛选" value={query} onChange={event => setQuery(event.target.value)} />
    </label>}
    <div className="sr-evidence-list">
      {visible?.map(item => <div className="sr-evidence" key={item.path}>
        <input type="checkbox" aria-label={`选择证据 ${item.path}`} checked={selected.has(item.path)} disabled={busy}
          onChange={event => {
            const next = new Set(selected);
            if (event.target.checked) next.add(item.path);
            else next.delete(item.path);
            setSelected(next);
          }} />
        <details><summary><span>{item.path}</span></summary><pre>{item.text || "（文件内容为空）"}</pre></details>
      </div>)}
      {evidence === null && <p className="sr-subtle">{busy ? "正在读取可选证据…" : "未能读取证据文件。"}</p>}
      {visible?.length === 0 && <p className="sr-subtle">{evidence?.length ? "没有匹配的文件路径。" : "当前项目没有可供分析的证据。可返回基础信息手动填写业务理解。"}</p>}
    </div>
    <footer className="sr-dialog-foot"><span role="status">已选 {paths.length} 个文件</span>
      <button className="sr-button" disabled={busy} onClick={onRetry}>刷新证据</button>
      <button className="sr-button sr-primary" disabled={!paths.length || busy || provider?.status !== "connected" || !provider.revision} onClick={() => onAnalyze(paths)}>发送所选证据并分析</button>
    </footer>
  </>;
}

export function ExportPanel({ checks, receipt, projectPath, declaredPages, busy, onExport, onPreflight, onClose }: {
  checks: Check[] | null; receipt: ExportReceipt | null; busy: boolean; onExport: () => void; onPreflight: () => void; onClose: () => void;
  projectPath: string; declaredPages: string | undefined;
}) {
  if (receipt) return <>
    <div className="sr-export-body"><h3>输出目录</h3><p className="sr-path-text">{receipt.directory}</p>
      <h3>已生成文件（{receipt.files.length}）</h3><ul className="sr-output-list">{receipt.files.map(path => <li key={path}><Icon name="paper" /><span title={path}>{path}</span></li>)}</ul>
      {receipt.warnings.length > 0 && <><h3>导出提醒</h3><ul>{receipt.warnings.map((warning, i) => <li key={i}>{warning}</li>)}</ul></>}
    </div><footer className="sr-dialog-foot"><button className="sr-button sr-primary" onClick={onClose}>完成</button></footer>
  </>;
  const issues = checks?.filter(check => checkKind(check.status) !== "pass");
  const blocked = !checks?.length || issues?.some(check => checkKind(check.status) !== "warn");
  return <>
    <div className="sr-export-body">
      <p className="sr-path-text">项目目录　{projectPath}</p>
      <p>确认后将生成或更新本项目的登记材料。Word 排版后可核对实际页数。</p>
      <ul className="sr-output-list">{[["操作手册", "DOCX"], ["源代码材料", declaredPages && /^\d+$/.test(declaredPages) ? `DOCX · 申报 ${declaredPages} 页` : "DOCX"], ["登记申请表信息", "TXT"]].map(([name, format]) =>
        <li key={name}><Icon name="paper" /><span>{name}</span><small>{format}</small></li>)}</ul>
      <h3>导出前预检</h3>
      {checks === null ? <p>{busy ? "正在读取预检结果…" : "尚未取得预检结果，请重新预检。"}</p> :
        checks.length === 0 ? <p>此次预检未返回检查项。</p> :
        issues?.length ? <ul className="sr-issues">{issues.map((item, i) =>
          <li key={i}><strong>{item.name}</strong><p>{item.detail || item.status}</p></li>)}</ul> :
          <p className="sr-good">全部 {checks.length} 项检查已通过。</p>}
    </div>
    <footer className="sr-dialog-foot"><button className="sr-button" disabled={busy} onClick={onPreflight}>查看材料预检</button>
      <button className="sr-button sr-primary" disabled={busy || blocked} onClick={onExport}><Icon name="export" />确认导出</button></footer>
  </>;
}

export function ProjectPicker({ recent, active, busy, dirty, onOpen, onResume }: {
  recent: string[]; active?: string; busy: boolean; dirty: boolean; onOpen: () => void; onResume: (path: string) => void;
}) {
  return <div className="sr-picker">
    {dirty && <p>切换项目前将保存当前修改。</p>}
    <button className="sr-button sr-primary" disabled={busy} onClick={onOpen}><Icon name="folder" />打开项目目录</button>
    <h3>最近项目</h3>
    {recent.length ? <ul>{recent.map(path => <li key={path}><button disabled={busy || path === active} onClick={() => onResume(path)}>
      <Icon name="folder" /><span><strong>{folderName(path)}</strong><small>{path}</small></span>{path === active && <em>当前项目</em>}
    </button></li>)}</ul> : <p>打开过的项目会出现在这里。</p>}
  </div>;
}
