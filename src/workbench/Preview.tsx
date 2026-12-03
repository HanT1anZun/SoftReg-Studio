import { useEffect, useMemo, useRef, useState } from "react";
import { APPLICATION_FIELDS, BASIC_FIELDS } from "./Editors";
import { codePages, fieldPages, isCodeDensity, manualPages, sameSelection } from "./paperLayout";
import type { CodePaperPage, PaperRow } from "./paperLayout";
import { checkKind, DEFAULT_CODE_LINES_PER_PAGE } from "./types";
import type { Check, Draft, ProjectView, ViewId } from "./types";
import "./preview.css";

interface PreviewProps {
  view: ViewId;
  project: ProjectView;
  draft: Draft;
  checks: Check[] | null;
}

const titles: Record<ViewId, string> = {
  basics: "软件著作权登记申请表",
  application: "软件著作权登记申请表",
  manual: "操作手册",
  code: "源程序鉴别材料",
  preflight: "材料预检报告"
};
const SHEET_WIDTH = 595;
const SHEET_HEIGHT = SHEET_WIDTH * 297 / 210;
type Page = { rows: PaperRow[] } | CodePaperPage | { message: string };

function PreviewIcon({ name }: { name: "sheet" | "prev" | "next" | "minus" | "plus" }) {
  const paths = {
    sheet: "M5 2.5h8.5L18 7v14H5z M13 2.5V7h5 M8 12h7 M8 16h5",
    prev: "m14.5 6-6 6 6 6",
    next: "m9.5 6 6 6-6 6",
    minus: "M5 12h14",
    plus: "M5 12h14 M12 5v14"
  };
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}

function RowContent({ row }: { row: PaperRow }) {
  if (row.kind === "image") {
    return <figure className="sr-sheet-figure">
      <img src={row.imageUrl} alt={row.text} />
      <figcaption>{row.text}</figcaption>
    </figure>;
  }
  if (row.kind === "field") {
    return <div className="sr-sheet-field" role="row" style={{ minHeight: row.height }}>
      <span role="rowheader">{row.label}</span><span role="cell">{row.text}</span>
    </div>;
  }
  return <div className={`sr-sheet-${row.kind}`} style={{ minHeight: row.height }}>{row.text}</div>;
}

function usePaperPages({ view, project, draft, checks }: PreviewProps): Page[] {
  const { fields, manual, selectedFiles, screenshotMethod } = draft;
  const savedDensity = project.codeLinesPerPage ?? DEFAULT_CODE_LINES_PER_PAGE;
  return useMemo((): Page[] => {
    if (view === "code") {
      if ((draft.codeLinesPerPage ?? DEFAULT_CODE_LINES_PER_PAGE) !== savedDensity) {
        return [{ message: "每页行数已修改，保存后可核对重新分页的代码材料。" }];
      }
      if (!sameSelection(project.selectedFiles, selectedFiles)) {
        return [{ message: "选材已修改，保存后可核对新的代码页。" }];
      }
      if (!selectedFiles.length) return [{ message: "选择并保存源文件后，此处将展示代码材料。" }];
      if (!isCodeDensity(savedDensity)) {
        return [{ message: "当前每页行数无效，请填写 50 至 65 之间的整数并保存。" }];
      }
      const pages = codePages(project.codePreview || [], savedDensity);
      return pages.length ? pages : [{ message: "当前项目尚无可预览的代码内容。" }];
    }
    if (view === "manual") {
      const shots = project.screenshots?.filter(item => item.selected && item.method === screenshotMethod);
      const pages = manualPages(manual, shots);
      return pages.length ? pages.map(rows => ({ rows })) : [{ message: "手册正文尚未填写。" }];
    }
    if (view === "preflight") {
      if (!checks?.length) return [{ message: checks ? "本次预检未返回检查项。" : "运行材料预检后，此处将展示检查结果。" }];
      const statuses = { pass: "通过", fail: "未通过", warn: "提醒", unknown: "" };
      const entries = checks.map(({ name, status, detail }): [string, string] => {
        const result = statuses[checkKind(status)] || status;
        return [name, [result, detail].filter(Boolean).join("\n")];
      });
      return fieldPages(entries).map(rows => ({ rows }));
    }
    const keys = view === "basics" ? BASIC_FIELDS : [...new Set<string>([...APPLICATION_FIELDS, ...Object.keys(fields)])];
    return fieldPages(keys.map(key => [key, fields[key] ?? ""] as const)).map(rows => ({ rows }));
  }, [view, fields, manual, selectedFiles, screenshotMethod, draft.codeLinesPerPage, savedDensity,
    project.screenshots, project.selectedFiles, project.codePreview, checks]);
}

function PaperViewer(props: PreviewProps & { zoom: number; onZoom: (value: number) => void }) {
  const { view, draft, zoom, onZoom } = props;
  const pages = usePaperPages(props);
  const [requestedPage, setRequestedPage] = useState(0);
  const [fit, setFit] = useState(0);
  const viewport = useRef<HTMLDivElement>(null);
  const index = Math.min(requestedPage, pages.length - 1);
  const page = pages[index];
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const measure = () => {
      if (element.clientWidth <= 0) return;
      const width = Math.max(1, element.clientWidth - 48);
      const height = Math.max(1, element.clientHeight - 40);
      setFit(Math.min(width / SHEET_WIDTH, height / SHEET_HEIGHT, 1));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (index !== requestedPage) setRequestedPage(index);
    viewport.current?.scrollTo(0, 0);
  }, [index, requestedPage]);
  const scale = fit * zoom / 100;
  const title = titles[view];
  const fieldPage = "rows" in page && page.rows[0]?.kind === "field";
  return <section className="sr-paper-panel" aria-label="纸张预览">
    <div className="sr-paper-titlebar">
      <h2><PreviewIcon name="sheet" />纸张预览</h2>
      <span>A4 · 210 × 297 mm</span>
    </div>
    <div className="sr-paper-viewport" ref={viewport} tabIndex={0} aria-label="预览纸张，可滚动">
      <div className="sr-paper-pad">
        <div className="sr-paper-size" style={{ width: SHEET_WIDTH * scale, height: SHEET_HEIGHT * scale }}>
          <article className="sr-sheet" aria-label={`${title}，预览第 ${index + 1} 页`}
            style={{ width: SHEET_WIDTH, height: SHEET_HEIGHT, transform: `scale(${scale})`, visibility: fit ? "visible" : "hidden" }}>
            <div className="sr-sheet-head"><span>{draft.fields["软件全称"] || "软件全称待填写"}</span>
              <span>{draft.fields["版本号"]}</span></div>
            <h3>{title}</h3>
            <div className="sr-sheet-body">
              {"message" in page ? <p className="sr-sheet-empty">{page.message}</p> :
                "code" in page ? <ol className="sr-sheet-code" aria-label="材料代码行" start={page.firstLine}
                  style={{ lineHeight: `${610 / page.linesPerPage}px` }}>
                  {page.code.map((line, i) => <li key={i}>
                    <span aria-hidden="true">{page.firstLine + i}</span><code>{line}</code>
                  </li>)}
                </ol> :
                <div role={fieldPage ? "table" : undefined} aria-label={fieldPage ? title : undefined}>
                  {page.rows.map((row, i) => <RowContent row={row} key={i} />)}
                </div>}
            </div>
            <div className="sr-sheet-foot"><span>{"code" in page ? `源程序 · 每页 ${page.linesPerPage} 行` : "排版预览"}</span>
              <span>第 {index + 1} 页</span></div>
          </article>
        </div>
      </div>
    </div>
    <div className="sr-paper-controls">
      <div className="sr-paper-paging" aria-label="预览翻页">
        <button type="button" title="上一页" aria-label="上一页" disabled={pages.length < 2}
          onClick={() => setRequestedPage((index + pages.length - 1) % pages.length)}><PreviewIcon name="prev" /></button>
        <output aria-live="polite" aria-label="预览页码">{index + 1} / {pages.length}</output>
        <button type="button" title="下一页" aria-label="下一页" disabled={pages.length < 2}
          onClick={() => setRequestedPage((index + 1) % pages.length)}><PreviewIcon name="next" /></button>
      </div>
      <div className="sr-paper-zoom">
        <button type="button" title="缩小预览" aria-label="缩小预览" disabled={zoom <= 70}
          onClick={() => onZoom(Math.max(70, zoom - 10))}><PreviewIcon name="minus" /></button>
        <input aria-label="纸张缩放比例" title="100% 适合窗口" aria-valuetext={`${zoom}%`}
          type="range" min="70" max="120" step="1" value={zoom} onChange={e => onZoom(Number(e.target.value))} />
        <button type="button" title="放大预览" aria-label="放大预览" disabled={zoom >= 120}
          onClick={() => onZoom(Math.min(120, zoom + 10))}><PreviewIcon name="plus" /></button>
        <button className="sr-paper-percentage" type="button" title="恢复为适合窗口" aria-label="恢复为适合窗口"
          onClick={() => onZoom(100)}>{zoom}%</button>
      </div>
    </div>
    <p className="sr-paper-note">屏幕预览供内容核对，最终分页以导出文件为准。</p>
  </section>;
}

export function Preview(props: PreviewProps) {
  const [zoom, setZoom] = useState(100);
  return <PaperViewer key={`${props.project.path}/${props.view}`} {...props} zoom={zoom} onZoom={setZoom} />;
}
