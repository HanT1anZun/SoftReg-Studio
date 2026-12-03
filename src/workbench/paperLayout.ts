// The preview sheet has a fixed internal size. Zoom scales the whole sheet
// after pagination, so resizing the workbench never changes its page breaks.
const BODY_HEIGHT = 612;

export type PaperRow = {
  kind: "field" | "heading" | "text" | "literal" | "caption" | "image";
  label?: string;
  imageUrl?: string;
  text: string;
  height: number;
};

// Budget Chinese characters at full width and narrow Latin letters at half
// width. The margins leave room for differences between Windows serif fonts.
function* wrapText(text: string, columns: number): Generator<string> {
  let line = "";
  let width = 0;
  for (const char of text.replace(/\r\n?/g, "\n")) {
    if (char === "\n") {
      yield line;
      line = "";
      width = 0;
      continue;
    }
    const advance = /[\u0000-\u00ff]/.test(char) && !/[MW@%&]/.test(char) ? 1 : 2;
    if (width + advance > columns) {
      yield line;
      line = "";
      width = 0;
    }
    line += char;
    width += advance;
  }
  yield line;
}

function packRows(rows: Iterable<PaperRow>): PaperRow[][] {
  const pages: PaperRow[][] = [];
  let page: PaperRow[] = [];
  let height = 0;
  for (const row of rows) {
    if (page.length && height + row.height > BODY_HEIGHT) {
      pages.push(page);
      page = [];
      height = 0;
    }
    page.push(row);
    height += row.height;
  }
  if (page.length) pages.push(page);
  return pages;
}

export function fieldPages(entries: ReadonlyArray<readonly [string, string]>): PaperRow[][] {
  function* rows(): Generator<PaperRow> {
    for (const [label, rawValue] of entries) {
      const value = rawValue || "待填写";
      let lines: string[] = [];
      const labelLines = [...wrapText(label, 16)];
      const makeRow = (first: boolean): PaperRow => {
        const caption = first ? labelLines : ["续表"];
        return {
          kind: "field", label: caption.join("\n"), text: lines.join("\n"),
          height: Math.max(caption.length, lines.length) * 19 + 13
        };
      };
      let first = true;
      for (const line of wrapText(value, 44)) {
        if (lines.length === 12) {
          yield makeRow(first);
          lines = [];
          first = false;
        }
        lines.push(line);
      }
      yield makeRow(first);
    }
  }
  return packRows(rows());
}

export interface PaperScreenshot {
  id: string;
  name: string;
  previewUrl?: string;
  exists?: boolean;
}

function trustedThumbnail(shot: PaperScreenshot | undefined): string | undefined {
  if (!shot?.previewUrl || shot.exists === false) return;
  if (/^data:image\/(png|jpeg|webp);base64,[a-z\d+/=]+$/i.test(shot.previewUrl)) return shot.previewUrl;
  try {
    const url = new URL(shot.previewUrl);
    if (url.protocol === "file:" && !url.host) {
      const parts = decodeURIComponent(url.pathname).split("/");
      const filename = parts.at(-1) ?? "";
      if (parts.at(-2) === "截图库" && filename.split(".")[0] === shot.id &&
          /^[a-f\d]{32}\.(png|jpe?g|webp)$/i.test(filename)) return url.href;
    }
  } catch { /* A missing thumbnail keeps the reference visible in the manual. */ }
}

function* paragraphRows(kind: "heading" | "text" | "literal" | "caption", text: string): Generator<PaperRow> {
  const columns = kind === "heading" ? 56 : 62;
  let lines: string[] = [];
  const makeRow = (): PaperRow => ({
    kind, text: lines.join("\n"),
    height: lines.length * (kind === "heading" ? 24 : 20) + (kind === "heading" ? 12 : 7)
  });
  for (const line of wrapText(text, columns)) {
    if (lines.length === 8) {
      yield makeRow();
      lines = [];
    }
    lines.push(line);
  }
  yield makeRow();
}

export function manualPages(markdown: string, shots: readonly PaperScreenshot[] = []): PaperRow[][] {
  function* rows(): Generator<PaperRow> {
    let fence = "";
    let nextShot = 0;
    for (const raw of markdown.split(/\r\n?|\n/)) {
      const text = raw.trim();
      const marker = text.match(/^(`{3,}|~{3,})/);
      if (marker && (!fence || marker[1].startsWith(fence))) {
        fence = fence ? "" : marker[1];
        continue;
      }
      if (!text && !fence) continue;
      if (fence) {
        yield* paragraphRows("literal", raw.replace(/\t/g, "    "));
        continue;
      }
      const fragments = text.replace(/<!--[^>]*截图[^>]*-->/g, "【截图预留：操作截图】")
        .split(/(【截图预留：[^】]*】|!\[[^\]]*\]\([^)]+\))/);
      for (const fragment of fragments) {
        if (!fragment.trim()) continue;
        const placeholder = fragment.match(/^【截图预留：([^】]*)】$/);
        const image = fragment.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
        if (placeholder || image) {
          const target = image?.[2].trim().replace(/\s+["'][^"']*["']$/, "").replace(/^<|>$/g, "").replaceAll("\\", "/");
          const id = target?.match(/^\.\.\/截图\/([a-f\d]{32})\.(?:png|jpe?g|webp)$/i)?.[1];
          const shot = placeholder ? shots[nextShot++] : shots.find(item => item.id === id);
          const imageUrl = trustedThumbnail(shot);
          const caption = placeholder?.[1] || image?.[1] || shot?.name || "操作截图";
          if (imageUrl) {
            yield { kind: "image", text: caption, imageUrl, height: 204 };
          } else {
            yield* paragraphRows("caption", placeholder ? fragment : `插图引用　${caption}（${target}）`);
          }
          continue;
        }
        const heading = fragment.match(/^#{1,6}\s+(.+)$/);
        const content = (heading ? heading[1] : fragment)
          .replace(/^[-*+]\s+/, "• ")
          .replace(/\*\*([^*]+)\*\*/g, "$1")
          .replace(/`([^`]+)`/g, "$1");
        yield* paragraphRows(heading ? "heading" : "text", content);
      }
    }
  }
  return packRows(rows());
}

export interface CodePaperPage {
  code: string[];
  firstLine: number;
  linesPerPage: number;
}

export function isCodeDensity(value: number): boolean {
  return Number.isInteger(value) && value >= 50 && value <= 65;
}

export function codePages(lines: readonly string[], linesPerPage: number): CodePaperPage[] {
  if (!isCodeDensity(linesPerPage)) {
    throw new RangeError("代码材料的每页行数须为 50 至 65 之间的整数。");
  }
  const pages: CodePaperPage[] = [];
  for (let index = 0; index < lines.length; index += linesPerPage) {
    pages.push({ code: lines.slice(index, index + linesPerPage), firstLine: index + 1, linesPerPage });
  }
  return pages;
}

export function sameSelection(saved: readonly string[], draft: readonly string[]): boolean {
  return saved.length === draft.length && saved.every((path, index) => path === draft[index]);
}
