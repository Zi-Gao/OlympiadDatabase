import type { SubjectId } from "../types/data";

export const SUBJECT_LIST: { id: SubjectId; label: string; short: string }[] = [
  { id: "math", label: "数学", short: "数" },
  { id: "physics", label: "物理", short: "物" },
  { id: "chemistry", label: "化学", short: "化" },
  { id: "biology", label: "生物学", short: "生" },
  { id: "informatics", label: "信息学", short: "信" },
];

export const SUBJECT_LABEL: Record<string, string> = {
  math: "数学",
  physics: "物理",
  chemistry: "化学",
  biology: "生物学",
  informatics: "信息学",
};

export const STAGE_LABEL: Record<string, string> = {
  international: "国际赛",
  national: "全国赛",
  national_final: "全国决赛",
  selection: "选拔 / 集训队",
  regional: "省级赛区 / 联赛",
  league: "联赛",
  special: "专项赛",
  other: "其他",
};

export const PROVENANCE_LABEL: Record<string, string> = {
  primary: "直接发布原件",
  archived_primary: "网页存档原件",
  reprint_verified: "转载并核对原件",
  reprint: "转载来源",
  secondary_archive: "第三方档案",
  unclassified: "未分类",
};

export const PUB_STATUS_LABEL: Record<string, string> = {
  published: "正式发布",
  provisional: "公示名单",
  corrected: "更正公告",
};

export const AWARD_LEVEL_OPTIONS: { value: string; label: string }[] = [
  { value: "1", label: "一等 / 金牌" },
  { value: "2", label: "二等 / 银牌" },
  { value: "3", label: "三等 / 铜牌" },
  { value: "none", label: "其他 / 未分级" },
];

export const ISSUE_CATEGORY_LABEL: Record<string, string> = {
  access: "访问受限",
  ocr: "待 OCR",
  parse: "待调整解析",
  format: "文件格式异常",
  source: "来源不符",
  review: "待核对",
  cache_miss: "离线无缓存",
  out_of_scope: "超出口径",
};

export function formatNumber(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  return n.toLocaleString("zh-CN");
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1048576).toFixed(2)} MB`;
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return "—";
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`;
  const mins = Math.floor(ms / 60000);
  const secs = ((ms % 60000) / 1000).toFixed(0);
  return `${mins}m ${secs}s`;
}

export function downloadCsv(
  filename: string,
  columns: string[],
  rows: Record<string, unknown>[]
): void {
  const escapeCell = (val: unknown): string => {
    if (val === null || val === undefined) return "";
    const str = String(val);
    if (/[",\n\r]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const header = columns.map(escapeCell).join(",");
  const body = rows.map((row) => columns.map((c) => escapeCell(row[c])).join(",")).join("\n");
  const blob = new Blob(["\uFEFF" + header + "\n" + body], {
    type: "text/csv;charset=utf-8;",
  });
  triggerDownload(blob, filename);
}

export function downloadJson(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], {
    type: "application/json;charset=utf-8;",
  });
  triggerDownload(blob, filename);
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
