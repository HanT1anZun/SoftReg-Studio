import { useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Draft, ProjectView, Stage, ViewId } from './types';
import { matchCodeRecommendations } from './codeRecommendations';
import './editors.css';

export const BASIC_FIELDS = ['软件全称', '软件简称', '版本号', '软件分类', '开发完成日期', '著作权人'];
export const APPLICATION_FIELDS = [
  '软件全称', '软件简称', '版本号', '软件分类', '开发完成日期', '开发方式', '软件说明', '发表状态',
  '首次发表日期', '著作权人', '权利范围', '权利取得方式', '开发的硬件环境', '运行的硬件环境',
  '开发该软件的操作系统', '软件开发环境 / 开发工具', '该软件的运行平台 / 操作系统',
  '软件运行支撑环境 / 支持软件', '编程语言', '源程序量', '开发目的', '面向领域 / 行业',
  '软件的主要功能', '软件的技术特点', '页数',
];

const CHOICES: Record<string, string[]> = {
  软件分类: ['应用软件', '嵌入式软件', '中间件', '系统软件', '其他'],
  开发方式: ['单独开发', '合作开发', '委托开发', '下达任务开发'],
  软件说明: ['原创', '修改（含翻译软件、合成软件）'],
  发表状态: ['已发表', '未发表'],
  权利范围: ['全部权利', '部分权利'],
  权利取得方式: ['原始取得', '继受取得'],
};

type EditorProps = {
  view: ViewId;
  project: ProjectView;
  draft: Draft;
  onChange: (patch: Partial<Draft>) => void;
  onSave: () => void;
  onConfirm: (stage: Stage) => void;
  onEvidence: () => void;
  onScreenshots: (options: { method: string; [key: string]: unknown }) => void;
  busy: boolean;
};

function Sheet({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return <section className="sr-editor-sheet">
    <header className="sr-editor-sheet-head"><h3>{title}</h3>{aside}</header>
    {children}
  </section>;
}

function Field({ name, fields, onChange }: {
  name: string; fields: Draft['fields']; onChange: EditorProps['onChange'];
}) {
  const value = fields[name] ?? '';
  const change = (next: string) => onChange({ fields: { ...fields, [name]: next } });
  const options = CHOICES[name];
  const long = name === '软件的主要功能' || name === '软件的技术特点' || name === '开发目的';
  const date = name === '开发完成日期' || name === '首次发表日期';
  const count = name === '源程序量' || name === '页数';
  const chars = Array.from(value.replace(/\s/g, '')).length;
  return <label className={'sr-editor-field' + (long || name === '著作权人' || name.includes(' / ') ? ' sr-editor-wide' : '')}>
    <span>{name}{name === '软件简称' && <small>选填</small>}</span>
    {options ? <select aria-label={name} value={value} onChange={e => change(e.target.value)}>
      <option value="">请选择</option>
      {value && !options.includes(value) && <option value={value}>{value}</option>}
      {options.map(option => <option key={option}>{option}</option>)}
    </select> : long ? <textarea aria-label={name} rows={name === '软件的主要功能' ? 6 : 3} value={value} onChange={e => change(e.target.value)} />
    : <input aria-label={name} value={value} onChange={e => change(e.target.value)}
        type={date && (!value || /^\d{4}-\d{2}-\d{2}$/.test(value)) ? 'date' : 'text'}
        inputMode={count ? 'numeric' : undefined}
        placeholder={date ? 'YYYY-MM-DD' : count ? '填写行数或页数' : undefined} />}
    {name === '软件的主要功能' && <small className="sr-editor-hint">已填 {chars.toLocaleString()} 字，需填写 500–1,300 个非空白字符。</small>}
  </label>;
}

function StageActions({ onSave, onConfirm, stage, label }: Pick<EditorProps, 'onSave' | 'onConfirm'> & {
  stage: Stage; label: string;
}) {
  return <div className="sr-editor-actions">
    <button type="button" className="sr-button" onClick={onSave}>保存修改</button>
    <button type="button" className="sr-button sr-primary" onClick={() => onConfirm(stage)}>{label}</button>
  </div>;
}

type Business = Record<string, unknown>;
type Column = { key: string; label: string; list?: boolean };
const moduleColumns: Column[] = [
  { key: 'title', label: '模块名称' }, { key: 'purpose', label: '用途' }, { key: 'usage', label: '使用场景' },
  { key: 'entry', label: '操作入口' }, { key: 'visible_elements', label: '界面元素', list: true },
  { key: 'operation_steps', label: '操作步骤', list: true }, { key: 'validation_rules', label: '校验规则', list: true },
  { key: 'feedback', label: '操作反馈', list: true }, { key: 'evidence', label: '证据路径', list: true },
  { key: 'screenshot', label: '截图位置' },
];
const businessTables: { key: string; label: string; columns: Column[] }[] = [
  { key: 'manual_modules', label: '页面与操作模块', columns: moduleColumns },
  { key: 'system_requirements', label: '系统要求', columns: [
    { key: 'item', label: '项目' }, { key: 'minimum', label: '最低配置' }, { key: 'recommended', label: '推荐配置' },
  ] },
  { key: 'faq', label: '常见问题', columns: [{ key: 'question', label: '问题' }, { key: 'answer', label: '解答' }] },
  { key: 'glossary', label: '术语表', columns: [{ key: 'term', label: '术语' }, { key: 'definition', label: '释义' }] },
];

function objectValue(value: unknown): Business {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Business : {};
}
function lineText(value: unknown) {
  return Array.isArray(value) ? value.join('\n') : typeof value === 'string' ? value : '';
}
function BusinessField({ column, value, change }: { column: Column; value: unknown; change: (next: unknown) => void }) {
  const { key, label, list } = column;
  return <label className="sr-editor-field sr-editor-wide">
    <span>{label}{list && <small>每行一项</small>}</span>
    <textarea value={lineText(value)} rows={key === 'main_functions' ? 5 : 2}
      onChange={e => change(list ? e.target.value.split('\n') : e.target.value)} />
  </label>;
}

function BusinessFeatures({ names, details, change }: {
  names: string[]; details: Business; change: (patch: Business) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [index, setIndex] = useState<number | null>(null);
  const [name, setName] = useState('');
  const [detail, setDetail] = useState('');
  const duplicate = names.some((item, i) => item === name.trim() && i !== index);
  const edit = (i: number | null) => {
    const original = i === null ? '' : names[i];
    setIndex(i);
    setName(original);
    setDetail(i === null ? '' : lineText(details[original]));
    dialog.current?.showModal();
  };
  const remove = (i: number) => {
    const remaining = names.filter((_, at) => at !== i);
    const nextDetails = { ...details };
    if (!remaining.includes(names[i])) delete nextDetails[names[i]];
    change({ business_features: remaining, business_feature_details: nextDetails });
  };
  const apply = () => {
    const key = name.trim();
    if (!key || duplicate) return;
    const nextNames = index === null ? [...names, key] : names.map((item, i) => i === index ? key : item);
    const nextDetails = { ...details, [key]: detail };
    if (index !== null && !nextNames.includes(names[index])) delete nextDetails[names[index]];
    change({ business_features: nextNames, business_feature_details: nextDetails });
    dialog.current?.close();
  };
  return <details className="sr-editor-detail">
    <summary>业务功能与说明 <small>{names.length}</small></summary>
    {names.map((item, i) => <div className="sr-editor-record" key={i}>
      <strong>{item}</strong>
      <span>{lineText(details[item])}</span>
      <div><button type="button" className="sr-editor-link" onClick={() => edit(i)}>编辑</button>
        <button type="button" className="sr-editor-link" onClick={() => remove(i)}>移除</button></div>
    </div>)}
    <button type="button" className="sr-button" onClick={() => edit(null)}>添加功能</button>
    <dialog ref={dialog} className="sr-editor-feature-dialog" aria-label="业务功能">
      <form onSubmit={e => { e.preventDefault(); apply(); }}>
        <h3>{index === null ? '添加业务功能' : '编辑业务功能'}</h3>
        <label className="sr-editor-field"><span>功能名称</span><input autoFocus value={name} onChange={e => setName(e.target.value)} /></label>
        {duplicate && <small role="alert">已有同名功能，请填写不同的名称。</small>}
        <label className="sr-editor-field"><span>功能说明</span><textarea rows={4} value={detail} onChange={e => setDetail(e.target.value)} /></label>
        <div className="sr-editor-actions">
          <button type="button" className="sr-button" onClick={() => dialog.current?.close()}>取消</button>
          <button type="submit" className="sr-button sr-primary" disabled={!name.trim() || duplicate}>应用到草稿</button>
        </div>
      </form>
    </dialog>
  </details>;
}

function BusinessEditor({ draft, project, onChange, onEvidence, onSave, onConfirm }: EditorProps) {
  const business = draft.business ?? {};
  const change = (patch: Business) => onChange({ business: { ...business, ...patch } });
  const features: string[] = Array.isArray(business.business_features) ? business.business_features.map(String) : [];
  const details = objectValue(business.business_feature_details);
  const confirmed = !!project.confirmations.business && JSON.stringify(draft.business) === JSON.stringify(project.business);
  const userFields: Column[] = [
    { key: 'product_positioning', label: '产品定位' }, { key: 'industry', label: '面向领域 / 行业' },
    { key: 'target_users', label: '目标用户', list: true }, { key: 'core_value', label: '核心价值' },
    { key: 'operation_flow', label: '典型操作流程', list: true }, { key: 'application_purpose', label: '开发目的' },
    { key: 'main_functions', label: '主要功能（500–1,300 字）' }, { key: 'technical_characteristics', label: '技术特点' },
  ];
  return <Sheet title="业务理解" aside={<span className="sr-editor-status">{confirmed ? '已确认' : '待确认'}</span>}>
    <div className="sr-editor-sheet-body">
      <p className="sr-editor-note">{lineText(business.product_positioning) || '核对项目中的业务证据，整理软件用途、目标用户和操作流程。'}</p>
      <button type="button" className="sr-button" onClick={onEvidence}>选择证据并分析</button>
      <details className="sr-editor-detail">
        <summary>编辑业务理解</summary>
        <div className="sr-editor-fields">
          {userFields.map(column => <BusinessField key={column.key} column={column} value={business[column.key]} change={next => change({ [column.key]: next })} />)}
        </div>
        <BusinessFeatures names={features} details={details} change={change} />
        {businessTables.map(table => {
          const current = business[table.key];
          const rows = Array.isArray(current) ? current : [];
          return <details key={table.key} className="sr-editor-detail">
            <summary>{table.label} <small>{rows.length}</small></summary>
            {rows.map((row, index) => {
              const record = objectValue(row);
              return <div className="sr-editor-record" key={index}>
                {table.columns.map(column => <BusinessField key={column.key} column={column}
                  value={record[column.key] ?? (column.key === 'usage' ? record.usage_scenario : undefined)} change={next => change({
                    [table.key]: rows.map((entry, i) => i === index ? { ...record, [column.key]: next } : entry),
                  })} />)}
                <button type="button" className="sr-editor-link" onClick={() => change({ [table.key]: rows.filter((_, i) => i !== index) })}>移除此项</button>
              </div>;
            })}
            <button type="button" className="sr-button" onClick={() => change({ [table.key]: [...rows, {}] })}>添加一项</button>
          </details>;
        })}
      </details>
    </div>
    <StageActions onSave={onSave} onConfirm={onConfirm} stage="business" label="确认业务理解" />
  </Sheet>;
}

function Basics(props: EditorProps) {
  return <>
    <Sheet title="软件信息">
      <div className="sr-editor-sheet-body sr-editor-fields">
        {BASIC_FIELDS.map(name => <Field key={name} name={name} fields={props.draft.fields} onChange={props.onChange} />)}
      </div>
      <div className="sr-editor-actions"><button type="button" className="sr-button" onClick={props.onSave}>保存基础信息</button></div>
    </Sheet>
    <BusinessEditor {...props} />
  </>;
}

function Application({ project, draft, onChange, onSave, onConfirm }: EditorProps) {
  const [review, setReview] = useState(false);
  const groups = [
    { name: '软件与著作权', keys: APPLICATION_FIELDS.slice(0, 12) },
    { name: '开发与运行环境', keys: APPLICATION_FIELDS.slice(12, 20) },
    { name: '功能与技术特点', keys: APPLICATION_FIELDS.slice(20) },
  ];
  const extra = Object.keys(draft.fields).filter(k => !APPLICATION_FIELDS.includes(k));
  if (extra.length) groups.push({ name: '其他字段', keys: extra });
  const confirmed = project.confirmations['application-fields'] && JSON.stringify(draft.fields) === JSON.stringify(project.fields);
  return <Sheet title="申请表字段" aside={<span className="sr-editor-status">{confirmed ? '已确认' : '待确认'}</span>}>
    <div className="sr-editor-mode" role="group" aria-label="申请表显示方式">
      <button type="button" aria-pressed={!review} onClick={() => setReview(false)}>填写</button>
      <button type="button" aria-pressed={review} onClick={() => setReview(true)}>核对</button>
    </div>
    {groups.map((group, index) => <details key={group.name} className="sr-editor-form-group" open={index === 0}>
      <summary>{group.name}<small>{group.keys.length} 项</small></summary>
      {review ? <dl className="sr-editor-review">{group.keys.map(name => <div key={name}>
        <dt>{name}</dt><dd>{draft.fields[name]?.trim() || '未填写'}</dd>
      </div>)}</dl> : <div className="sr-editor-fields">{group.keys.map(name => <Field key={name} name={name} fields={draft.fields} onChange={onChange} />)}</div>}
    </details>)}
    <StageActions onSave={onSave} onConfirm={onConfirm} stage="application-fields" label="确认申请表字段" />
  </Sheet>;
}

function manualSections(markdown: string) {
  const all: { level: number; start: number; title: string }[] = [];
  let offset = 0;
  let fence = '';
  for (const line of markdown.split(/(?<=\n)/)) {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = '';
    } else if (!fence) {
      const header = line.match(/^ {0,3}(#{1,6})[ \t]+(.+?)[ \t\r\n]*$/);
      if (header) all.push({ level: header[1].length, start: offset, title: header[2] });
    }
    offset += line.length;
  }
  const depth = all.length > 1 && all[0].level === 1 && all.slice(1).every(item => item.level > 1)
    ? Math.min(...all.slice(1).map(item => item.level))
    : all.reduce((level, item) => Math.min(level, item.level), 7);
  return all.filter(item => item.level === depth);
}

const screenshotChoices = [
  { key: 'user-supplied', label: '自行截图' },
  { key: 'playwright-cli', label: 'Playwright 截图' },
  { key: 'skip', label: '跳过截图' },
];

function Screenshots({ project, draft, onChange, onScreenshots, onConfirm }: EditorProps) {
  const [url, setUrl] = useState('');
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null);
  const removalDialog = useRef<HTMLDialogElement>(null);
  const method = draft.screenshotMethod;
  const confirmed = project.confirmations['screenshot-method'] && method === project.screenshotMethod;
  const images = project.screenshots ?? [];
  const matching = images.filter(image => image.method === method);
  const reorder = (index: number, delta: number) => {
    if (!matching[index + delta]) return;
    const order = images.map(image => image.id);
    const from = order.indexOf(matching[index].id);
    const to = order.indexOf(matching[index + delta].id);
    [order[from], order[to]] = [order[to], order[from]];
    onScreenshots({ method, order });
  };
  const toggle = (id: string) => {
    const selected = matching.filter(image => image.id === id ? !image.selected : image.selected).map(image => image.id);
    onScreenshots({ method, selected });
  };
  return <Sheet title="手册截图" aside={<span className="sr-editor-status">{confirmed ? '方式已确认' : '方式待确认'}</span>}>
    <div className="sr-editor-sheet-body">
      <div role="radiogroup" aria-label="截图方式" className="sr-editor-choice-row">
        {screenshotChoices.map(item => <label key={item.key}>
          <input type="radio" name="sr-screenshot-method" checked={method === item.key}
            onChange={() => onChange({ screenshotMethod: item.key })} />{item.label}
        </label>)}
      </div>
      {method === 'playwright-cli' && <label className="sr-editor-field">
        <span>本机页面地址</span><input type="url" value={url} onChange={e => setUrl(e.target.value)} placeholder="http://127.0.0.1" />
      </label>}
      {matching.length > 0 && <ol className="sr-editor-images" aria-label="当前方式的截图">{matching.map((image, index) => <li key={image.id}>
        <input type="checkbox" aria-label={'选用截图 ' + image.name} checked={image.selected} onChange={() => toggle(image.id)} />
        {image.previewUrl && image.exists && <img src={image.previewUrl} alt="" loading="lazy" />}
        <div className="sr-editor-image-body"><span>{image.name}<small>{!image.exists ? '文件缺失' : image.selected ? '已选用' : '未选用'}</small></span>
          <div className="sr-editor-image-tools">
            <button type="button" className="sr-editor-link" disabled={!index} aria-label={'上移截图 ' + image.name} onClick={() => reorder(index, -1)}>上移</button>
            <button type="button" className="sr-editor-link" disabled={index + 1 === matching.length} aria-label={'下移截图 ' + image.name} onClick={() => reorder(index, 1)}>下移</button>
            <button type="button" className="sr-editor-link" aria-label={'移除截图 ' + image.name} onClick={() => {
              setRemoving(image);
              removalDialog.current?.showModal();
            }}>移除</button>
          </div>
        </div>
      </li>)}</ol>}
      <dialog className="sr-editor-feature-dialog" ref={removalDialog} aria-label="移除项目截图">
        <h3>移除项目截图？</h3>
        <p className="sr-editor-removal-copy">将从此项目的截图库移除“{removing?.name}”。</p>
        <div className="sr-editor-actions">
          <button type="button" className="sr-button" autoFocus onClick={() => removalDialog.current?.close()}>取消</button>
          <button type="button" className="sr-button sr-primary" onClick={() => {
            removalDialog.current?.close();
            if (removing) onScreenshots({ method, remove: [removing.id] });
          }}>确认移除</button>
        </div>
      </dialog>
    </div>
    <div className="sr-editor-actions">
      {method === 'user-supplied' && <button type="button" className="sr-button" onClick={() => onScreenshots({ method })}>选择截图文件</button>}
      {method === 'playwright-cli' && <button type="button" className="sr-button" disabled={!url.trim()}
        onClick={() => onScreenshots({ method, url: url.trim() })}>截取当前页面</button>}
      <button type="button" className="sr-button sr-primary" disabled={!method} onClick={() => onConfirm('screenshot-method')}>确认截图方式</button>
    </div>
  </Sheet>;
}

function Manual(props: EditorProps) {
  const { draft, onChange, onSave } = props;
  const editor = useRef<HTMLTextAreaElement>(null);
  const dragSection = useRef<number | null>(null);
  const sections = useMemo(() => manualSections(draft.manual), [draft.manual]);
  const move = (from: number, to: number) => {
    if (from === to || !sections[from] || !sections[to]) return;
    const prefix = draft.manual.slice(0, sections[0].start);
    const blocks = sections.map((item, index) => draft.manual.slice(item.start, sections[index + 1]?.start));
    const [block] = blocks.splice(from, 1);
    blocks.splice(to, 0, block);
    const eol = draft.manual.includes('\r\n') ? '\r\n' : '\n';
    onChange({ manual: prefix + blocks.map((part, i) => i < blocks.length - 1 && !part.endsWith('\n') ? part + eol : part).join('') });
  };
  return <>
    <Sheet title="手册正文" aside={<span className="sr-editor-status">Markdown</span>}>
      <div className="sr-editor-sheet-body">
        {sections.length > 0 && <details className="sr-editor-outline">
          <summary>章节大纲 <small>{sections.length} 章</small></summary>
          <ol>{sections.map((section, i) => <li key={section.start}
            draggable onDragStart={() => { dragSection.current = i; }}
            onDragOver={e => e.preventDefault()} onDragEnd={() => { dragSection.current = null; }}
            onDrop={e => { e.preventDefault(); if (dragSection.current !== null) move(dragSection.current, i); dragSection.current = null; }}>
            <button type="button" className="sr-editor-link sr-editor-chapter" onClick={() => {
              const area = editor.current;
              if (!area) return;
              area.focus();
              area.setSelectionRange(section.start, section.start);
              const textBefore = draft.manual.slice(0, section.start);
              // Browser selection APIs do not scroll a textarea to an off-screen caret in every Chromium version.
              area.scrollTop = (textBefore.split('\n').length - 1) * parseFloat(getComputedStyle(area).lineHeight);
            }}>{section.title}</button>
            <button className="sr-editor-link" type="button" aria-label={'上移“' + section.title + '”'} disabled={i === 0} onClick={() => move(i, i - 1)}>上移</button>
            <button className="sr-editor-link" type="button" aria-label={'下移“' + section.title + '”'} disabled={i === sections.length - 1} onClick={() => move(i, i + 1)}>下移</button>
          </li>)}</ol>
        </details>}
        <textarea className="sr-editor-manual" ref={editor} aria-label="操作手册正文" rows={16}
          spellCheck={false} placeholder="输入操作步骤，使用 Markdown 标题组织章节。"
          value={draft.manual} onChange={e => onChange({ manual: e.target.value })} />
      </div>
      <div className="sr-editor-actions"><button type="button" className="sr-button" onClick={onSave}>保存手册</button></div>
    </Sheet>
    <Screenshots {...props} />
  </>;
}

function Code({ project, draft, onChange, onSave, onConfirm }: EditorProps) {
  const [query, setQuery] = useState('');
  const [onlySelected, setOnlySelected] = useState(false);
  const [page, setPage] = useState(0);
  const selected = useMemo(() => new Set(draft.selectedFiles), [draft.selectedFiles]);
  const byPath = useMemo(() => new Map(project.files.map(file => [file.path, file])), [project.files]);
  const rawRecommendations = draft.business?.code_recommendations;
  const recommendations = useMemo(() => matchCodeRecommendations(rawRecommendations, byPath), [rawRecommendations, byPath]);
  const selectedOptions = useMemo(() => draft.selectedFiles.map(path => ({ path, lines: byPath.get(path)?.lines })), [draft.selectedFiles, byPath]);
  const matching = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (onlySelected ? selectedOptions : project.files).filter(file => file.path.toLowerCase().includes(needle));
  }, [query, onlySelected, project.files, selectedOptions]);
  const pageSize = 40;
  const pages = Math.max(1, Math.ceil(matching.length / pageSize));
  const shownPage = Math.min(page, pages - 1);
  const visible = matching.slice(shownPage * pageSize, (shownPage + 1) * pageSize);
  const allVisible = visible.length > 0 && visible.every(f => selected.has(f.path));
  const lines = selectedOptions.reduce((n, item) => n + (item.lines ?? 0), 0);
  const setSelected = (path: string) => {
    onChange({ selectedFiles: selected.has(path) ? draft.selectedFiles.filter(item => item !== path) : [...draft.selectedFiles, path] });
  };
  const move = (path: string, delta: number) => {
    const i = draft.selectedFiles.indexOf(path);
    const next = [...draft.selectedFiles];
    if (i < 0 || i + delta < 0 || i + delta >= next.length) return;
    [next[i], next[i + delta]] = [next[i + delta], next[i]];
    onChange({ selectedFiles: next });
  };
  return <Sheet title="项目源文件" aside={<span className="sr-editor-status">{project.files.length} 个候选文件</span>}>
    <section className="sr-code-recommendations" aria-label="模型选材建议">
      <h4>模型选材建议</h4>
      {recommendations.size ? <ul>{Array.from(recommendations, ([path, reason]) =>
        <li key={path}>
          <div><code>{path}</code><p>{reason}</p></div>
          <button type="button" className="sr-button" disabled={selected.has(path)} aria-description={path}
            onClick={() => onChange({ selectedFiles: [...draft.selectedFiles, path] })}>
            {selected.has(path) ? '已选用' : '采用建议'}
          </button>
        </li>)}</ul> :
        <p>暂无与候选源码匹配的建议。可在基础信息中选择源码证据进行分析，也可直接勾选文件。</p>}
    </section>
    <div className="sr-editor-sheet-body sr-editor-code-bar">
      <label className="sr-editor-field sr-editor-density">
        <span>每页选材行数</span>
        <select aria-label="每页选材行数" aria-describedby="sr-density-help"
          value={draft.codeLinesPerPage} onChange={e => onChange({ codeLinesPerPage: Number(e.target.value) })}>
          {Array.from({ length: 16 }, (_, i) => i + 50).map(value => <option key={value} value={value}>{value} 行</option>)}
        </select>
      </label>
      <p id="sr-density-help" className="sr-editor-code-rule">此项用于估算选材页数。Word 导出时会重新分页，实测页数与申请表不一致时可在此调整后重新选材。</p>
      <div className="sr-editor-filter">
        <input type="search" value={query} aria-label="筛选源文件" placeholder="按文件名或路径筛选" onChange={e => { setQuery(e.target.value); setPage(0); }} />
        <label><input type="checkbox" checked={onlySelected} onChange={e => { setOnlySelected(e.target.checked); setPage(0); }} />仅看已选</label>
      </div>
      <div className="sr-editor-code-meta"><strong>已选 {selected.size} 个文件</strong><span>{lines.toLocaleString()} 行</span></div>
      <p className="sr-editor-code-rule">代码不足 60 页时提交全部，达到 60 页时取前后各 30 页。</p>
    </div>
    {visible.length > 0 ? <>
      <div className="sr-editor-files-head">
        <label><input type="checkbox" checked={allVisible} onChange={() => {
          const paths = new Set(visible.map(file => file.path));
          onChange({ selectedFiles: allVisible ? draft.selectedFiles.filter(path => !paths.has(path)) : [...new Set([...draft.selectedFiles, ...paths])] });
        }} />本页文件</label><span>行数</span>
      </div>
      <ul className="sr-editor-files">{visible.map(file => <li key={file.path}>
        <label><input type="checkbox" checked={selected.has(file.path)} onChange={() => setSelected(file.path)} />
          <span>{file.path}</span>
        </label>
        {typeof file.lines === 'number' ? <span className="sr-editor-file-lines">{file.lines.toLocaleString()}</span> : <span>已移除</span>}
        {onlySelected && <div className="sr-editor-sort">
          <button type="button" className="sr-editor-link" aria-label={'上移 ' + file.path} disabled={draft.selectedFiles[0] === file.path} onClick={() => move(file.path, -1)}>上移</button>
          <button type="button" className="sr-editor-link" aria-label={'下移 ' + file.path} disabled={draft.selectedFiles[draft.selectedFiles.length - 1] === file.path} onClick={() => move(file.path, 1)}>下移</button>
        </div>}
      </li>)}</ul>
    </> : <p className="sr-editor-empty">{query ? '没有匹配的文件。' : onlySelected ? '尚未选中源文件。' : '当前项目未发现候选源文件。'}</p>}
    {pages > 1 && <div className="sr-editor-pager">
      <button type="button" className="sr-editor-link" disabled={shownPage === 0} onClick={() => setPage(shownPage - 1)}>上一页</button>
      <span>{shownPage + 1} / {pages}</span>
      <button type="button" className="sr-editor-link" disabled={shownPage === pages - 1} onClick={() => setPage(shownPage + 1)}>下一页</button>
    </div>}
    <StageActions stage="code-selection" label="确认代码选材" onSave={onSave} onConfirm={onConfirm} />
  </Sheet>;
}

export function Editors(props: EditorProps) {
  const { view, busy, project } = props;
  return <fieldset className="sr-editor-stack" disabled={busy} key={project.path}>
    {view === 'basics' && <Basics {...props} />}
    {view === 'application' && <Application {...props} />}
    {view === 'manual' && <Manual {...props} />}
    {view === 'code' && <Code {...props} />}
  </fieldset>;
}
