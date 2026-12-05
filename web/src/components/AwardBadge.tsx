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
      <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium bg-[#18181b] text-[#fafafa] dark:bg-[#fafafa] dark:text-[#09090b] whitespace-nowrap">
        {label}
      </span>
    );
  }
  if (level === 2) {
    return (
      <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium bg-[#e4e4e7] text-[#18181b] dark:bg-[#27272a] dark:text-[#e4e4e7] whitespace-nowrap">
        {label}
      </span>
    );
  }
  if (level === 3) {
    return (
      <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium border border-[#d4d4d8] text-[#3f3f46] dark:border-[#3f3f46] dark:text-[#a1a1aa] whitespace-nowrap">
        {label}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] text-[#71717a] dark:text-[#71717a] border border-transparent bg-[#f4f4f5] dark:bg-[#18181b] whitespace-nowrap">
      {label}
    </span>
  );
}

export function SubjectTag({ subject }: { subject: string }) {
  return (
    <span className="inline-flex items-center rounded border border-[#e4e4e7] dark:border-[#27272a] bg-[#fafafa] dark:bg-[#111113] px-1.5 py-0.5 text-[11px] font-medium text-[#3f3f46] dark:text-[#d4d4d8] whitespace-nowrap">
      {SUBJECT_LABEL[subject] || subject}
    </span>
  );
}

export function PubStatusTag({ status }: { status: string | null | undefined }) {
  if (!status || status === "published") return null;
  return (
    <span className="inline-flex items-center rounded border border-dashed border-[#a1a1aa] dark:border-[#52525b] px-1.5 py-0.5 text-[10px] font-medium text-[#52525b] dark:text-[#a1a1aa] whitespace-nowrap">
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
          ? "bg-[#f4f4f5] text-[#27272a] dark:bg-[#27272a] dark:text-[#e4e4e7]"
          : "border border-[#e4e4e7] text-[#71717a] dark:border-[#27272a] dark:text-[#a1a1aa]"
      }`}
    >
      {PROVENANCE_LABEL[provenance] || provenance}
    </span>
  );
}
