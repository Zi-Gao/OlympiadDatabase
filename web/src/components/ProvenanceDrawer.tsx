import { useEffect, useState } from "react";
import { Check, Copy, ExternalLink, GitFork, X } from "lucide-react";
import type { RecordRow } from "../types/data";
import type { GraphTarget } from "./EntityGraphModal";
import { PROVENANCE_LABEL, PUB_STATUS_LABEL, STAGE_LABEL, SUBJECT_LABEL } from "../lib/labels";
import { AwardBadge, ProvenanceTag, PubStatusTag, SubjectTag } from "./AwardBadge";

interface Props {
  record: RecordRow | null;
  onClose: () => void;
  onFilterByPerson?: (name: string) => void;
  onFilterBySchool?: (school: string) => void;
  onOpenGraph?: (target: GraphTarget) => void;
}

export function ProvenanceDrawer({
  record,
  onClose,
  onFilterByPerson,
  onFilterBySchool,
  onOpenGraph,
}: Props) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!record) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [record, onClose]);

  if (!record) return null;

  const copyCitation = () => {
    const parts = [
      record.year ? `${record.year}年` : "",
      SUBJECT_LABEL[record.subject] || record.subject,
      record.notice_title,
      record.name || record.participant_code || "",
      record.school || "",
      record.result || "",
      record.notice_url,
    ].filter(Boolean);
    navigator.clipboard.writeText(parts.join(" · ")).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        className="fixed inset-0 bg-black/25 dark:bg-black/60 backdrop-blur-[1px] transition-opacity"
        onClick={onClose}
      />
      <aside className="relative z-10 flex h-full w-full max-w-lg flex-col border-l border-[#e4e4e7] dark:border-[#27272a] bg-white dark:bg-[#09090b] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#e4e4e7] dark:border-[#27272a] px-5 py-4">
          <div className="min-w-0 pr-3">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-base font-semibold text-[#09090b] dark:text-[#fafafa]">
                {record.name || record.participant_code || "无姓名记录"}
              </h2>
              <SubjectTag subject={record.subject} />
              <PubStatusTag status={record.publication_status} />
            </div>
            <p className="mt-0.5 truncate text-xs text-[#71717a]">
              {[record.region, record.school, record.grade].filter(Boolean).join(" · ") || "—"}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-[#71717a] hover:bg-[#f4f4f5] dark:hover:bg-[#18181b] hover:text-[#09090b] dark:hover:text-[#fafafa]"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-5 space-y-6">
          {/* Quick actions */}
          <div className="flex flex-wrap gap-2">
            {record.name && onFilterByPerson && (
              <button
                type="button"
                onClick={() => {
                  onFilterByPerson(record.name!);
                  onClose();
                }}
                className="rounded-md border border-[#e4e4e7] dark:border-[#27272a] bg-[#fafafa] dark:bg-[#111113] px-2.5 py-1 text-xs font-medium text-[#09090b] dark:text-[#fafafa] hover:bg-[#f4f4f5] dark:hover:bg-[#18181b]"
              >
                查找同名全部记录
              </button>
            )}
            {record.school && onFilterBySchool && (
              <button
                type="button"
                onClick={() => {
                  onFilterBySchool(record.school!);
                  onClose();
                }}
                className="rounded-md border border-[#e4e4e7] dark:border-[#27272a] bg-[#fafafa] dark:bg-[#111113] px-2.5 py-1 text-xs font-medium text-[#09090b] dark:text-[#fafafa] hover:bg-[#f4f4f5] dark:hover:bg-[#18181b]"
              >
                查看该校获奖记录
              </button>
            )}
            {record.name && onOpenGraph && (
              <button
                type="button"
                onClick={() => {
                  onOpenGraph({
                    type: "person",
                    name: record.name!,
                    focusSchool: record.school || undefined,
                    focusRegion: record.region || undefined,
                  });
                }}
                className="inline-flex items-center gap-1 rounded-md border border-[#18181b] dark:border-[#fafafa] bg-[#18181b] dark:bg-[#fafafa] px-2.5 py-1 text-xs font-medium text-[#fafafa] dark:text-[#09090b] hover:opacity-90"
              >
                <GitFork className="h-3 w-3" />
                同名关联图
              </button>
            )}
            {record.school && onOpenGraph && (
              <button
                type="button"
                onClick={() => {
                  onOpenGraph({
                    type: "school",
                    school: record.school!,
                    region: record.region || undefined,
                  });
                }}
                className="inline-flex items-center gap-1 rounded-md border border-[#e4e4e7] dark:border-[#27272a] bg-[#fafafa] dark:bg-[#111113] px-2.5 py-1 text-xs font-medium text-[#09090b] dark:text-[#fafafa] hover:bg-[#f4f4f5] dark:hover:bg-[#18181b]"
              >
                <GitFork className="h-3 w-3" />
                学校关联图
              </button>
            )}
            <button
              type="button"
              onClick={copyCitation}
              className="inline-flex items-center gap-1 rounded-md border border-[#e4e4e7] dark:border-[#27272a] px-2.5 py-1 text-xs text-[#52525b] dark:text-[#a1a1aa] hover:bg-[#f4f4f5] dark:hover:bg-[#18181b]"
            >
              {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
              {copied ? "已复制引用" : "复制引用"}
            </button>
          </div>

          {/* Result details */}
          <section className="space-y-2.5">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#71717a]">
              获奖与成绩明细
            </h3>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 rounded-lg border border-[#e4e4e7] dark:border-[#27272a] bg-[#fafafa] dark:bg-[#111113] p-3.5 text-xs">
              <div>
                <dt className="text-[#71717a]">原始奖项</dt>
                <dd className="mt-1">
                  <AwardBadge level={record.award_level} text={record.result} />
                </dd>
              </div>
              <div>
                <dt className="text-[#71717a]">省奖 / 附加结果</dt>
                <dd className="mt-1 font-medium text-[#09090b] dark:text-[#fafafa]">
                  {record.province_award || "—"}
                </dd>
              </div>
              <div>
                <dt className="text-[#71717a]">总分 / 名次</dt>
                <dd className="mt-1 font-mono tabular-nums text-[#09090b] dark:text-[#fafafa]">
                  {record.score !== null && record.score !== undefined ? record.score : "—"}
                  {" / "}
                  {record.rank !== null && record.rank !== undefined ? `#${record.rank}` : "—"}
                </dd>
              </div>
              <div>
                <dt className="text-[#71717a]">准考证号 / 编号</dt>
                <dd className="mt-1 font-mono text-[#09090b] dark:text-[#fafafa]">
                  {record.participant_code || "—"}
                </dd>
              </div>
              <div>
                <dt className="text-[#71717a]">年份 / 赛事系列</dt>
                <dd className="mt-1 font-mono text-[#09090b] dark:text-[#fafafa]">
                  {record.year ?? "—"} · {record.series || "—"}
                </dd>
              </div>
              <div>
                <dt className="text-[#71717a]">阶段 / 公告状态</dt>
                <dd className="mt-1 text-[#09090b] dark:text-[#fafafa]">
                  {(record.stage && STAGE_LABEL[record.stage]) || record.stage || "—"} ·{" "}
                  {(record.publication_status && PUB_STATUS_LABEL[record.publication_status]) ||
                    record.publication_status ||
                    "—"}
                </dd>
              </div>
            </dl>
          </section>

          {/* Provenance & Links */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#71717a]">
                数据来源与溯源
              </h3>
              <ProvenanceTag provenance={record.provenance} />
            </div>

            <div className="space-y-3 rounded-lg border border-[#e4e4e7] dark:border-[#27272a] bg-[#fafafa] dark:bg-[#111113] p-3.5 text-xs">
              <div>
                <div className="text-[#71717a]">所属公告（第 {record.row_number} 行）</div>
                <a
                  href={record.notice_url}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-1 inline-flex items-start gap-1 font-medium text-[#09090b] dark:text-[#fafafa] hover:underline break-all"
                >
                  <span>{record.notice_title}</span>
                  <ExternalLink className="mt-0.5 h-3 w-3 shrink-0 text-[#71717a]" />
                </a>
              </div>

              <div>
                <div className="text-[#71717a]">实际提取文件 / 页面</div>
                <a
                  href={record.source_url}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-1 inline-flex items-start gap-1 font-mono text-[11px] text-[#3f3f46] dark:text-[#d4d4d8] hover:underline break-all"
                >
                  <span>{record.source_url}</span>
                  <ExternalLink className="mt-0.5 h-3 w-3 shrink-0 text-[#71717a]" />
                </a>
                {record.archive_member && (
                  <div className="mt-1 font-mono text-[11px] text-[#71717a]">
                    压缩包成员：{record.archive_member}
                  </div>
                )}
              </div>

              {record.reprint_url && (
                <div>
                  <div className="text-[#71717a]">转载链接</div>
                  <a
                    href={record.reprint_url}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-1 inline-flex items-start gap-1 font-mono text-[11px] text-[#3f3f46] dark:text-[#d4d4d8] hover:underline break-all"
                  >
                    <span>{record.reprint_url}</span>
                    <ExternalLink className="mt-0.5 h-3 w-3 shrink-0 text-[#71717a]" />
                  </a>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3 border-t border-[#e4e4e7] dark:border-[#27272a] pt-2.5">
                <div>
                  <div className="text-[#71717a]">来源分类</div>
                  <div className="mt-0.5 font-medium text-[#09090b] dark:text-[#fafafa]">
                    {PROVENANCE_LABEL[record.provenance] || record.provenance}
                  </div>
                </div>
                <div>
                  <div className="text-[#71717a]">提取方式</div>
                  <div className="mt-0.5 font-mono text-[#09090b] dark:text-[#fafafa]">
                    {record.processing_method}
                  </div>
                </div>
              </div>

              {record.processing_note && (
                <div className="border-t border-[#e4e4e7] dark:border-[#27272a] pt-2.5">
                  <div className="text-[#71717a]">处理备注</div>
                  <p className="mt-1 leading-relaxed text-[#3f3f46] dark:text-[#d4d4d8]">
                    {record.processing_note}
                  </p>
                </div>
              )}

              {record.source_note && (
                <div className="border-t border-[#e4e4e7] dark:border-[#27272a] pt-2.5">
                  <div className="text-[#71717a]">公告来源说明</div>
                  <p className="mt-1 leading-relaxed text-[#3f3f46] dark:text-[#d4d4d8]">
                    {record.source_note}
                  </p>
                </div>
              )}
            </div>
          </section>
        </div>
      </aside>
    </div>
  );
}
