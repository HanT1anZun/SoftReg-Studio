export type ViewId = "basics" | "manual" | "code" | "application" | "preflight";
export type Stage = "business" | "screenshot-method" | "code-selection" | "application-fields" | "markdown";
export const DEFAULT_CODE_LINES_PER_PAGE = 56;

export interface Draft {
  fields: Record<string, string>;
  business: Record<string, unknown> | null;
  manual: string;
  selectedFiles: string[];
  codeLinesPerPage: number;
  screenshotMethod: string;
}

export interface ProjectView extends Draft {
  path: string;
  files: { path: string; lines: number }[];
  confirmations: Record<string, boolean>;
  codePreview?: string[];
  screenshots?: {
    id: string; name: string; method: string; selected: boolean;
    url: string; exists: boolean; previewUrl: string;
  }[];
}

export interface Check {
  name: string;
  status: string;
  detail: string;
}

export interface Evidence {
  path: string;
  text: string;
}

export interface ExportReceipt {
  directory: string;
  files: string[];
  warnings: string[];
}

export const stages: { id: Stage; label: string; view: ViewId }[] = [
  { id: "business", label: "业务理解", view: "basics" },
  { id: "screenshot-method", label: "截图方式", view: "manual" },
  { id: "code-selection", label: "源代码选材", view: "code" },
  { id: "application-fields", label: "申请表字段", view: "application" },
  { id: "markdown", label: "材料终稿", view: "preflight" },
];

export function draftFrom(project: ProjectView): Draft {
  const { fields, business, manual, selectedFiles, screenshotMethod } = project;
  return { fields, business, manual, selectedFiles, screenshotMethod, codeLinesPerPage: project.codeLinesPerPage ?? DEFAULT_CODE_LINES_PER_PAGE };
}

export function changes(project: ProjectView, draft: Draft): Partial<Draft> {
  const patch: Partial<Draft> = {};
  if (draft.fields !== project.fields) {
    const fields = Object.fromEntries(Object.entries(draft.fields).filter(([key, value]) => project.fields[key] !== value));
    if (Object.keys(fields).length) patch.fields = fields;
  }
  if (project.manual !== draft.manual) patch.manual = draft.manual;
  if ((project.codeLinesPerPage ?? DEFAULT_CODE_LINES_PER_PAGE) !== draft.codeLinesPerPage) patch.codeLinesPerPage = draft.codeLinesPerPage;
  if (project.screenshotMethod !== draft.screenshotMethod) patch.screenshotMethod = draft.screenshotMethod;
  if (project.business !== draft.business && JSON.stringify(project.business) !== JSON.stringify(draft.business)) {
    patch.business = draft.business;
  }
  if (project.selectedFiles !== draft.selectedFiles &&
      (project.selectedFiles.length !== draft.selectedFiles.length ||
       draft.selectedFiles.some((path, index) => project.selectedFiles[index] !== path))) {
    patch.selectedFiles = draft.selectedFiles;
  }
  return patch;
}

export function checkKind(status: string): "pass" | "warn" | "fail" | "unknown" {
  switch (status.toLowerCase()) {
    case "pass": case "passed": case "ok": case "success": case "通过": return "pass";
    case "warn": case "warning": case "警告": case "提醒": return "warn";
    case "fail": case "failed": case "error": case "blocked": case "未通过": return "fail";
    default: return "unknown";
  }
}

export function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() || path;
}
