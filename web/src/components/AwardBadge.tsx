import { PROVENANCE_LABEL, PUB_STATUS_LABEL, SUBJECT_LABEL } from "../lib/labels";

export function AwardBadge({
  level,
  text,
}: {
  level: number | null | undefined;
  text?: string | null;
}) {
  const label = text?.trim() || (level === 1 ? "一等奖" : level === 2 ? "二等奖" : level === 3 ? "三等奖" : "—");
  if (level === 1) {
    return (
      <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium bg-amber-50/90 text-amber-800 ring-1 ring-inset ring-amber-300/60 dark:bg-amber-400/15 dark:text-amber-300 dark:ring-amber-400/30 whitespace-nowrap">
        {label}
      </span>
    );
  }
  if (level === 2) {
    return (
      <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium bg-slate-100/90 text-slate-700 ring-1 ring-inset ring-slate-300/65 dark:bg-slate-400/15 dark:text-slate-200 dark:ring-slate-400/25 whitespace-nowrap">
        {label}
      </span>
    );
  }
  if (level === 3) {
    return (
      <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium bg-orange-50/75 text-orange-800/85 ring-1 ring-inset ring-orange-200/75 dark:bg-orange-400/10 dark:text-orange-200/90 dark:ring-orange-300/25 whitespace-nowrap">
        {label}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] text-[#71717a] dark:text-[#8b949e] border border-transparent bg-[#f4f4f5] dark:bg-[#1c2330] whitespace-nowrap">
      {label}
    </span>
  );
}

const SUBJECT_STYLES: Record<string, string> = {
  math: "border-blue-200/70 bg-blue-50/55 text-blue-700/90 dark:border-blue-400/25 dark:bg-blue-400/10 dark:text-blue-300",
  physics: "border-violet-200/70 bg-violet-50/55 text-violet-700/90 dark:border-violet-400/25 dark:bg-violet-400/10 dark:text-violet-300",
  chemistry: "border-emerald-200/70 bg-emerald-50/55 text-emerald-700/90 dark:border-emerald-400/25 dark:bg-emerald-400/10 dark:text-emerald-300",
  biology: "border-teal-200/70 bg-teal-50/55 text-teal-700/90 dark:border-teal-400/25 dark:bg-teal-400/10 dark:text-teal-300",
  informatics: "border-sky-200/70 bg-sky-50/55 text-sky-700/90 dark:border-sky-400/25 dark:bg-sky-400/10 dark:text-sky-300",
};

export function SubjectTag({ subject }: { subject: string }) {
  const tint =
    SUBJECT_STYLES[subject] ||
    "border-[#e4e4e7] bg-[#fafafa] text-[#3f3f46] dark:border-[#2a323f] dark:bg-[#1c2330] dark:text-[#b1bac4]";
  return (
    <span
      className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap ${tint}`}
    >
      {SUBJECT_LABEL[subject] || subject}
    </span>
  );
}

export function PubStatusTag({ status }: { status: string | null | undefined }) {
  if (!status || status === "published") return null;
  return (
    <span className="inline-flex items-center rounded border border-dashed border-[#a1a1aa] dark:border-amber-400/40 dark:bg-amber-400/10 px-1.5 py-0.5 text-[10px] font-medium text-[#52525b] dark:text-amber-300 whitespace-nowrap">
      {PUB_STATUS_LABEL[status] || status}
    </span>
  );
}

export function ProvenanceTag({ provenance }: { provenance: string | null | undefined }) {
  if (!provenance) return null;
  const isPrimary = provenance === "primary" || provenance === "archived_primary";
  return (
    <span
      className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap ${
        isPrimary
          ? "bg-[#f4f4f5] text-[#27272a] dark:bg-[#212833] dark:text-[#c9d1d9]"
          : "border border-[#e4e4e7] text-[#71717a] dark:border-[#2a323f] dark:text-[#8b949e]"
      }`}
    >
      {PROVENANCE_LABEL[provenance] || provenance}
    </span>
  );
}
