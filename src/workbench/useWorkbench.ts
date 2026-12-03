import { useEffect, useRef, useState } from "react";
import { analysisRequest, type Provider } from "./evidence";
import { changes, draftFrom, stages, type Check, type Draft, type Evidence, type ExportReceipt, type ProjectView, type Stage } from "./types";

interface Session { project: ProjectView; draft: Draft }
type Panel = "projects" | "evidence" | "export" | "discard" | null;
type Feedback = { kind: "info" | "error"; text: string } | null;
type Bridge = { invoke: (action: string, payload?: unknown) => Promise<unknown> };

function invoke<T>(action: string, payload?: unknown): Promise<T> {
  const bridge = (window as Window & { studio?: Bridge }).studio;
  if (!bridge) return Promise.reject(new Error("工作台未连接桌面服务。请在 SoftReg Studio 桌面应用中打开项目。"));
  return bridge.invoke(action, payload) as Promise<T>;
}
function message(error: unknown) {
  return error instanceof Error ? error.message : String(error || "操作未完成，请重试。");
}

export function useWorkbench(onProjectChanged: () => void) {
  const [session, setSession] = useState<Session | null>(null);
  const [recent, setRecent] = useState<string[]>([]);
  const [loadingRecent, setLoadingRecent] = useState(true);
  const [operation, setOperation] = useState("");
  const locked = useRef(false);
  const recentEpoch = useRef(0);
  const [notice, setNotice] = useState<Feedback>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [evidence, setEvidence] = useState<Evidence[] | null>(null);
  const [provider, setProvider] = useState<Provider | null>(null);
  const [evidenceVersion, setEvidenceVersion] = useState(0);
  const [checks, setChecks] = useState<Check[] | null>(null);
  const [receipt, setReceipt] = useState<ExportReceipt | null>(null);
  const patch = session && changes(session.project, session.draft);
  const dirty = Boolean(patch && Object.keys(patch).length);

  useEffect(() => {
    const epoch = ++recentEpoch.current;
    invoke<string[]>("project.recent").then(paths => {
      if (epoch === recentEpoch.current) setRecent(paths);
    }).catch(error => {
      if (epoch === recentEpoch.current) setNotice({ kind: "error", text: message(error) });
    }).finally(() => { if (epoch === recentEpoch.current) setLoadingRecent(false); });
    return () => { ++recentEpoch.current; };
  }, []);

  function accept(project: ProjectView) {
    setSession({ project, draft: draftFrom(project) });
  }
  async function run(label: string, work: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setOperation(label);
    setNotice(null);
    try { await work(); }
    catch (error) { setNotice({ kind: "error", text: message(error) }); }
    finally { locked.current = false; setOperation(""); }
  }
  function inform(text: string) { setNotice({ kind: "info", text }); }
  function change(delta: Partial<Draft>) {
    if (locked.current) return;
    setSession(current => current && { ...current, draft: { ...current.draft, ...delta } });
    setChecks(null);
    setReceipt(null);
    setNotice(null);
  }
  async function persist() {
    if (!session) throw new Error("请先打开项目目录。");
    if (!dirty) return session.project;
    const project = await invoke<ProjectView>("material.update", patch);
    accept(project);
    return project;
  }
  function save() {
    return run("保存修改", async () => { await persist(); inform("当前修改已保存。"); });
  }
  function open(path?: string) {
    return run(path ? "恢复项目" : "打开目录", async () => {
      if (session && dirty) await persist();
      const project = path ? await invoke<ProjectView>("project.resume", { path }) : await invoke<ProjectView | null>("project.open");
      if (!project) return;
      accept(project);
      ++recentEpoch.current;
      setLoadingRecent(false);
      setRecent(previous => [project.path, ...previous.filter(item => item !== project.path)]);
      setChecks(null);
      setReceipt(null);
      setEvidence(null);
      setPanel(null);
      onProjectChanged();
      // Read the canonical list as the desktop may prune moved directories.
      try { setRecent(await invoke<string[]>("project.recent")); }
      catch (error) { setNotice({ kind: "error", text: `项目已打开，最近项目列表读取失败。${message(error)}` }); }
    });
  }
  function refresh() {
    return run("重新读取材料", async () => {
      if (dirty) await persist();
      accept(await invoke<ProjectView>("material.load"));
      setChecks(null);
      setReceipt(null);
      inform("已从项目目录重新读取材料。");
    });
  }
  function confirm(stage: Stage) {
    return run("确认材料", async () => {
      await persist();
      accept(await invoke<ProjectView>("material.confirm", { stage }));
      setChecks(null);
      setReceipt(null);
      inform(`已确认${stages.find(entry => entry.id === stage)?.label || "材料"}。`);
    });
  }
  function screenshots(options: { method: string; [key: string]: unknown }) {
    return run("处理截图", async () => {
      await persist();
      const updated = await invoke<ProjectView>("material.screenshots", options);
      accept(updated);
      setChecks(null);
      setReceipt(null);
      inform("已重新读取项目截图。");
    });
  }
  function pickEvidence() {
    return run("读取证据", async () => {
      setPanel("evidence");
      setEvidenceVersion(version => version + 1);
      setEvidence(null);
      setProvider(null);
      const [items, providers] = await Promise.all([invoke<Evidence[]>("material.evidence"), invoke<Provider[]>("model.list")]);
      setProvider(providers.find(item => item.isDefault) || null);
      setEvidence(items);
    });
  }
  function analyze(paths: string[]) {
    if (!evidence || !session) return;
    return run("分析所选证据", async () => {
      const request = await analysisRequest(provider, evidence, paths);
      const base = await persist();
      const business = await invoke<Record<string, unknown>>("model.analyze", request);
      if (!business || typeof business !== "object" || Array.isArray(business) || !Object.keys(business).length) {
        throw new Error("模型返回的业务理解为空或格式有误，请核对模型设置后重试。");
      }
      // Keep the generated draft available for retry even if the disk update fails.
      setSession({ project: base, draft: { ...draftFrom(base), business } });
      setChecks(null);
      setReceipt(null);
      setPanel(null);
      accept(await invoke<ProjectView>("material.update", { business }));
      inform("分析结果已保存，请核对业务理解后确认。");
    });
  }
  async function readChecks() {
    setChecks(null);
    await persist();
    // The source tree or a draft may have changed outside the desktop app.
    accept(await invoke<ProjectView>("material.load"));
    const result = await invoke<{ checks: Check[] }>("material.preflight");
    setChecks(result.checks);
  }
  function preflight() {
    return run("运行材料预检", async () => { await readChecks(); inform("预检已完成。"); });
  }
  function prepareExport() {
    return run("准备导出", async () => {
      setReceipt(null);
      setPanel("export");
      await readChecks();
    });
  }
  function exportFiles() {
    return run("生成材料包", async () => {
      setReceipt(await invoke<ExportReceipt>("material.export"));
      inform("材料包已导出。");
    });
  }
  function openSettings(show: () => void) {
    return run("打开模型设置", async () => { if (dirty) await persist(); setPanel(null); show(); });
  }
  function discard() {
    if (session) accept(session.project);
    setPanel(null);
    inform("已恢复到上次保存的内容。");
  }
  function closePanel() { if (!locked.current) setPanel(null); }
  function showPanel(value: Panel) { if (!locked.current) { setNotice(null); setPanel(value); } }

  return { session, recent, loadingRecent, operation, busy: Boolean(operation), dirty, notice, setNotice,
    panel, showPanel, closePanel, evidence, provider, evidenceVersion, checks, receipt, change, save, open, refresh, confirm, screenshots,
    pickEvidence, analyze, preflight, prepareExport, exportFiles, openSettings, discard };
}
