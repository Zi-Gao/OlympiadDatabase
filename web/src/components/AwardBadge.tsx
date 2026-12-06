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
      <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium bg-[#18181b] text-[#fafafa] dark:bg-amber-400/15 dark:text-amber-300 dark:ring-1 dark:ring-inset dark:ring-amber-400/30 whitespace-nowrap">
        {label}
      </span>
    );
  }
  if (level === 2) {
    return (
      <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium bg-[#e4e4e7] text-[#18181b] dark:bg-slate-400/15 dark:text-slate-200 dark:ring-1 dark:ring-inset dark:ring-slate-400/25 whitespace-nowrap">
        {label}
      </span>
    );
  }
  if (level === 3) {
    return (
      <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium border border-[#d4d4d8] text-[#3f3f46] dark:border-orange-300/25 dark:bg-orange-400/10 dark:text-orange-200/90 whitespace-nowrap">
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

const SUBJECT_DARK_STYLES: Record<string, string> = {
  math: "dark:border-blue-400/25 dark:bg-blue-400/10 dark:text-blue-300",
  physics: "dark:border-violet-400/25 dark:bg-violet-400/10 dark:text-violet-300",
  chemistry: "dark:border-emerald-400/25 dark:bg-emerald-400/10 dark:text-emerald-300",
  biology: "dark:border-teal-400/25 dark:bg-teal-400/10 dark:text-teal-300",
  informatics: "dark:border-sky-400/25 dark:bg-sky-400/10 dark:text-sky-300",
};

export function SubjectTag({ subject }: { subject: string }) {
  const darkTint =
    SUBJECT_DARK_STYLES[subject] ||
    "dark:border-[#2a323f] dark:bg-[#1c2330] dark:text-[#b1bac4]";
  return (
    <span
      className={`inline-flex items-center rounded border border-[#e4e4e7] bg-[#fafafa] px-1.5 py-0.5 text-[11px] font-medium text-[#3f3f46] whitespace-nowrap ${darkTint}`}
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
