export type SubjectId = "math" | "physics" | "chemistry" | "biology" | "informatics";

export type NavTab = "search" | "rankings" | "notices" | "sql" | "stats";

export type EntityTarget =
  | { type: "school"; schoolUid?: string; school: string; region?: string }
  | { type: "person"; personUid?: string; name: string; focusSchool?: string; focusRegion?: string };

export type NameMatchMode = "smart" | "exact" | "prefix" | "contains" | "initials" | "pinyin" | "fuzzy";

export type SortKey =
  | "points_desc"
  | "year_desc"
  | "year_asc"
  | "rank_asc"
  | "score_desc"
  | "name_asc";

export interface SubjectSummary {
  id: SubjectId;
  records: number;
  notices: number;
  minYear: number | null;
  maxYear: number | null;
  parquetFile: string;
  bytes: number;
}

export interface YearSubjectStat {
  year: number;
  subject: SubjectId;
  records: number;
  notices: number;
}

export interface ProvinceStat {
  region: string;
  total: number;
  award1: number;
  award2: number;
  award3: number;
}

export interface SchoolStat {
  school: string;
  region: string;
  total: number;
  award1: number;
  subjects: number;
}

export interface NoticeIssueItem {
  id: number;
  noticeId: number;
  noticeTitle: string;
  subject: SubjectId;
  year: number | null;
  url: string;
  category: string;
  reason: string;
}

export interface ManifestData {
  version: string;
  gitCommit?: string | null;
  generatedAt: string;
  totals: {
    records: number;
    notices: number;
    sourceFiles: number;
    issues: number;
    distinctNames: number;
    distinctSchools: number;
    minYear: number;
    maxYear: number;
    parquetBytes: number;
    dictsBytes?: number;
  };
  subjects: SubjectSummary[];
  facets: {
    regions: [string, number][];
    series: [string, number][];
    stages: [string, number][];
    grades: [string, number][];
    provenances: [string, number][];
    publicationStatuses: [string, number][];
  };
  stats: {
    byYearSubject: YearSubjectStat[];
    topProvinces: ProvinceStat[];
    topSchools: SchoolStat[];
    issues: NoticeIssueItem[];
  };
}

export interface NoticeItem {
  id: number;
  url: string;
  title: string;
  subject: SubjectId;
  series: string | null;
  year: number | null;
  edition: number | null;
  stage: string | null;
  recordType: string | null;
  publisher: string | null;
  region: string | null;
  publishedAt: string | null;
  publicationStatus: string | null;
  status: string;
  rowCount: number;
  provenances: string[];
  sourceCount: number;
  issueCount: number;
}

/** Compact tuple from schools.json: [schoolName, totalRecords, primaryRegion] */
export type SchoolTuple = [string, number, string];

export interface SearchFilters {
  name: string;
  nameMode: NameMatchMode;
  school: string;
  schoolExact: boolean;
  schools: string[]; // Merged multi-school filter from Entity Relation Graph
  participantCode: string;
  subjects: SubjectId[];
  yearMin: string;
  yearMax: string;
  regions: string[];
  awardLevels: string[]; // "1", "2", "3", "none"
  series: string[];
  stages: string[];
  resultKeyword: string;
  grade: string;
  scoreMin: string;
  scoreMax: string;
  rankMax: string;
  publicationStatuses: string[];
  provenances: string[];
  sort: SortKey;
  pageSize: number;
  page: number;
}

export interface RecordRow {
  notice_id: number;
  row_number: number;
  source_index: number;
  source_file_id: number;
  name: string | null;
  region: string | null;
  school: string | null;
  grade: string | null;
  result: string | null;
  award_level: number | null;
  score: number | null;
  rank: number | null;
  province_award: string | null;
  participant_code: string | null;
  subject: SubjectId;
  series: string | null;
  year: number | null;
  stage: string | null;
  record_type?: string | null;
  notice_title: string;
  notice_url: string;
  publication_status: string | null;
  provenance: string;
  reprint_url: string | null;
  related_notice_url: string | null;
  source_note: string | null;
  source_url: string;
  archive_member: string;
  processing_method: string;
  processing_note: string;
  school_id?: number | null;
  school_uid?: string | null;
  person_id?: number | null;
  person_uid?: string | null;
}

export interface SchoolRankingItem {
  schoolUid?: string;
  school: string;
  aliases: string[];
  region: string;
  totalScore: number;
  decayedScore: number;
  byRetireYear: Record<string, number>;
  bySubject: Record<string, number>;
  bySubjectDecayed: Record<string, number>;
  intlGold: number;
  selectionCount: number;
  nationalGold: number;
  regionalFirst: number;
  studentCount: number;
  activeStudents: number;
}

export interface PersonRankingItem {
  personUid?: string;
  name: string;
  region: string;
  schools: string[];
  subjects: SubjectId[];
  minYear: number;
  maxYear: number;
  retireYear: number;
  retiredYears: number;
  isActive: boolean;
  totalScore: number;
  decayedScore: number;
  bySubject: Record<string, number>;
  intlGold: number;
  selectionCount: number;
  nationalGold: number;
  regionalFirst: number;
  topAward: string;
  eventCount: number;
}

export interface SubjectCalibrationData {
  personDecayedFactors: Record<SubjectId, number>;
  personTotalFactors: Record<SubjectId, number>;
  schoolDecayedFactors: Record<SubjectId, number>;
  schoolTotalFactors: Record<SubjectId, number>;
  personTop10Decayed: Record<SubjectId, number>;
  personTop10Total: Record<SubjectId, number>;
  schoolDecayedMassShare: Record<SubjectId, number>;
}

export interface RankingsData {
  refYear: number;
  defaultDecay: number;
  subjectCalibration?: SubjectCalibrationData;
  schools: SchoolRankingItem[];
  persons: PersonRankingItem[];
}

export type EnginePhase =
  | "idle"
  | "loading_meta"
  | "booting"
  | "loading_data"
  | "creating_views"
  | "ready"
  | "error";

export type BootStepId =
  | "manifest"
  | "select_bundle"
  | "worker"
  | "wasm"
  | "connect"
  | "cache"
  | "parquet"
  | "views";

export type BootStepStatus = "pending" | "active" | "done" | "error" | "skipped";

export interface BootStep {
  id: BootStepId;
  label: string;
  status: BootStepStatus;
  detail?: string;
  host?: string;
  startedAt?: number;
  endedAt?: number;
  elapsedMs?: number;
  bytesLoaded?: number;
  bytesTotal?: number;
  error?: string;
}

export type ParquetFileStatus =
  | "pending"
  | "downloading"
  | "registering"
  | "done"
  | "error";

export interface ParquetFileProgress {
  fileName: string;
  label: string;
  status: ParquetFileStatus;
  fromCache: boolean;
  bytesLoaded: number;
  bytesTotal: number;
  startedAt?: number;
  elapsedMs?: number;
  error?: string;
}

export interface BootLogEntry {
  atMs: number;
  level: "info" | "warn" | "error";
  text: string;
}

export interface EngineStatus {
  phase: EnginePhase;
  message: string;
  loadedFiles: number;
  totalFiles: number;
  fromCache: boolean;
  error?: string;
  bootStartedAt: number | null;
  bootElapsedMs: number | null;
  activeStepId: BootStepId | null;
  bundleName?: string;
  bundleHost?: string;
  steps: BootStep[];
  files: ParquetFileProgress[];
  logs: BootLogEntry[];
  overallPercent: number;
}
