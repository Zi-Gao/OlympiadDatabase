import initSqlJs, { type Database } from "sql.js";
import sqlWasmUrl from "sql.js/dist/sql-wasm.wasm?url";
import type {
  RawNoticeIssueRow,
  RawNoticeRow,
  RawNoticeSourceRow,
  RawSchoolMetaRow,
  RawSourceFileRow,
} from "./columnarEngine";

export interface SerializedPartition {
  count: number;
  noticeIdx: Uint16Array;
  rowNumber: Uint32Array;
  sourceIndex: Uint8Array;
  awardLevel: Uint8Array;
  regionId: Uint16Array;
  gradeId: Uint16Array;
  resultId: Uint16Array;
  provinceAwardId: Uint8Array;
  schoolId: Uint16Array | Uint32Array;
  nameId: Uint32Array;
  schoolEntityId: Uint16Array | Uint32Array;
  personEntityId: Uint32Array;
  score: Float32Array;
  rank: Uint32Array;
  participantCodeEntries: [number, string][];
}

export interface SqlWorkerInitPayload {
  notices: RawNoticeRow[];
  sourceFiles: RawSourceFileRow[];
  noticeSources: RawNoticeSourceRow[];
  noticeIssues: RawNoticeIssueRow[];
  sourceFileMirrors: [number, number][];
  catalogErrors: [number, string, string, string][];
  schoolsMeta: RawSchoolMetaRow[];
  schoolEntityUids: Uint32Array;
  personEntityUids: Uint32Array;
  personNameIds: Uint32Array;
  unnamedPersonCodeEntries?: [number, string][];
  personCohorts: Uint16Array;
  regions: string[];
  grades: string[];
  results: string[];
  provinceAwards: string[];
  schools: string[];
  names: string[];
  partitions: SerializedPartition[];
}

type WorkerRequest =
  | { type: "init"; id: number; payload: SqlWorkerInitPayload }
  | { type: "query"; id: number; sql: string };

let db: Database | null = null;

function postProgress(message: string, percent: number) {
  self.postMessage({ type: "progress", message, percent });
}

async function handleInit(payload: SqlWorkerInitPayload): Promise<void> {
  postProgress("正在加载 SQLite-WASM (672 KiB)…", 10);
  const SQL = await initSqlJs({
    locateFile: () => sqlWasmUrl,
  });

  if (db) {
    db.close();
  }
  const database = new SQL.Database();
  db = database;
  database.run("PRAGMA synchronous = OFF; PRAGMA journal_mode = OFF; PRAGMA temp_store = MEMORY;");

  postProgress("正在创建数据表与元数据…", 20);
  db.run(`
    CREATE TABLE notices (
      id INTEGER PRIMARY KEY,
      url TEXT,
      title TEXT,
      subject TEXT,
      series TEXT,
      year INTEGER,
      edition INTEGER,
      stage TEXT,
      record_type TEXT,
      publisher TEXT,
      region TEXT,
      published_at TEXT,
      publication_status TEXT,
      catalog_url TEXT,
      status TEXT,
      data_file TEXT,
      row_count INTEGER,
      retained_previous INTEGER
    );
    CREATE TABLE source_files (
      id INTEGER PRIMARY KEY,
      url TEXT,
      archive_member TEXT,
      file_name TEXT,
      file_type TEXT,
      processing_method TEXT,
      processing_note TEXT,
      method_basis TEXT,
      reprint_page TEXT,
      related_notice TEXT,
      sha256 TEXT
    );
    CREATE TABLE notice_sources (
      notice_id INTEGER NOT NULL,
      source_index INTEGER NOT NULL,
      source_file_id INTEGER NOT NULL,
      label TEXT,
      row_count INTEGER,
      source_note TEXT,
      provenance TEXT,
      reprint_url TEXT,
      related_notice_url TEXT,
      PRIMARY KEY (notice_id, source_index)
    );
    CREATE TABLE notice_issues (
      id INTEGER PRIMARY KEY,
      notice_id INTEGER,
      url TEXT,
      archive_member TEXT,
      category TEXT,
      reason TEXT
    );
    CREATE TABLE source_file_mirrors (
      source_file_id INTEGER NOT NULL,
      mirror_file_id INTEGER NOT NULL,
      PRIMARY KEY (source_file_id, mirror_file_id)
    );
    CREATE TABLE catalog_errors (
      id INTEGER PRIMARY KEY,
      subject TEXT NOT NULL,
      source TEXT NOT NULL,
      reason TEXT NOT NULL
    );
    CREATE TABLE schools (
      id INTEGER PRIMARY KEY,
      uid TEXT NOT NULL,
      uid_int INTEGER NOT NULL,
      canonical_name TEXT NOT NULL,
      norm_name TEXT NOT NULL,
      region TEXT,
      aliases_json TEXT NOT NULL,
      record_count INTEGER NOT NULL
    );
    CREATE TABLE persons (
      id INTEGER PRIMARY KEY,
      uid TEXT NOT NULL,
      uid_int INTEGER NOT NULL,
      name TEXT NOT NULL,
      region TEXT,
      primary_school_id INTEGER,
      cohort INTEGER,
      min_year INTEGER,
      max_year INTEGER,
      record_count INTEGER NOT NULL
    );
    CREATE TABLE _d_region (id INTEGER PRIMARY KEY, v TEXT NOT NULL);
    CREATE TABLE _d_grade (id INTEGER PRIMARY KEY, v TEXT NOT NULL);
    CREATE TABLE _d_result (id INTEGER PRIMARY KEY, v TEXT NOT NULL);
    CREATE TABLE _d_province_award (id INTEGER PRIMARY KEY, v TEXT NOT NULL);
    CREATE TABLE _d_school (id INTEGER PRIMARY KEY, v TEXT NOT NULL);
    CREATE TABLE _d_name (id INTEGER PRIMARY KEY, v TEXT NOT NULL);
    CREATE TABLE _records (
      notice_id INTEGER NOT NULL,
      row_number INTEGER NOT NULL,
      source_index INTEGER NOT NULL,
      source_file_id INTEGER NOT NULL,
      name_id INTEGER,
      region_id INTEGER,
      school_dict_id INTEGER,
      grade_id INTEGER,
      result_id INTEGER,
      award_level INTEGER,
      score REAL,
      rank INTEGER,
      province_award_id INTEGER,
      participant_code TEXT,
      school_id INTEGER,
      person_id INTEGER
    );
  `);

  db.run("BEGIN TRANSACTION;");

  // Insert notices
  {
    const stmt = db.prepare(
      "INSERT INTO notices VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
    );
    for (const n of payload.notices) {
      stmt.run([
        n.id, n.url, n.title, n.subject, n.series, n.year, n.edition, n.stage,
        n.record_type, n.publisher, n.region, n.published_at, n.publication_status,
        n.catalog_url, n.status, n.data_file, n.row_count, n.retained_previous,
      ]);
    }
    stmt.free();
  }

  // Insert source_files
  {
    const stmt = db.prepare(
      "INSERT INTO source_files VALUES (?,?,?,?,?,?,?,?,?,?,?)"
    );
    for (const sf of payload.sourceFiles) {
      stmt.run([
        sf.id, sf.url, sf.archive_member, sf.file_name, sf.file_type,
        sf.processing_method, sf.processing_note, sf.method_basis,
        sf.reprint_page, sf.related_notice, sf.sha256,
      ]);
    }
    stmt.free();
  }

  // Insert notice_sources and build quick lookup for source_file_id
  const nsSourceFileId = new Map<number, number>();
  {
    const stmt = db.prepare(
      "INSERT INTO notice_sources VALUES (?,?,?,?,?,?,?,?,?)"
    );
    for (const ns of payload.noticeSources) {
      const noticeId = payload.notices[ns.noticeIdx].id;
      const sfId = payload.sourceFiles[ns.sourceFileIdx].id;
      nsSourceFileId.set((ns.noticeIdx << 8) | ns.sourceIndex, sfId);
      stmt.run([
        noticeId, ns.sourceIndex, sfId, ns.label, ns.row_count,
        ns.source_note, ns.provenance, ns.reprint_url, ns.related_notice_url,
      ]);
    }
    stmt.free();
  }

  // Insert notice_issues
  {
    const stmt = db.prepare("INSERT INTO notice_issues VALUES (?,?,?,?,?,?)");
    for (const ni of payload.noticeIssues) {
      stmt.run([ni.id, ni.notice_id, ni.url, ni.archive_member, ni.category, ni.reason]);
    }
    stmt.free();
  }

  // Insert source_file_mirrors
  {
    const stmt = db.prepare("INSERT INTO source_file_mirrors VALUES (?,?)");
    for (const [sfId, mId] of payload.sourceFileMirrors) {
      stmt.run([sfId, mId]);
    }
    stmt.free();
  }

  // Insert catalog_errors
  {
    const stmt = db.prepare("INSERT INTO catalog_errors VALUES (?,?,?,?)");
    for (const [id, subj, src, reason] of payload.catalogErrors) {
      stmt.run([id, subj, src, reason]);
    }
    stmt.free();
  }

  // Insert schools
  {
    const stmt = db.prepare("INSERT INTO schools VALUES (?,?,?,?,?,?,?,?)");
    for (const s of payload.schoolsMeta) {
      stmt.run([
        s.id,
        s.uid,
        payload.schoolEntityUids[s.id] ?? 0,
        s.canonical_name,
        s.norm_name,
        s.region,
        s.aliases_json,
        s.record_count,
      ]);
    }
    stmt.free();
  }

  // Insert persons (derive min_year, max_year, record_count, and modal region / primary_school_id from partitions)
  {
    const pCount = Math.max(0, payload.personEntityUids.length - 1);
    const pMinY = new Uint16Array(pCount + 1);
    const pMaxY = new Uint16Array(pCount + 1);
    const pCnt = new Uint16Array(pCount + 1);
    const pRegion = new Uint16Array(pCount + 1);
    const pRegionCnt = new Uint16Array(pCount + 1);
    const pSchool = new Uint32Array(pCount + 1);
    const pSchoolCnt = new Uint16Array(pCount + 1);
    const multiRegion = new Map<number, Map<number, number>>();
    const multiSchool = new Map<number, Map<number, number>>();

    for (const part of payload.partitions) {
      for (let i = 0; i < part.count; i++) {
        const pid = part.personEntityId[i];
        if (pid === 0 || pid > pCount) continue;
        pCnt[pid]++;
        const y = payload.notices[part.noticeIdx[i]]?.year ?? 0;
        if (y > 0) {
          if (pMinY[pid] === 0 || y < pMinY[pid]) pMinY[pid] = y;
          if (y > pMaxY[pid]) pMaxY[pid] = y;
        }
        const rId = part.regionId[i];
        if (rId > 0) {
          const rm = multiRegion.get(pid);
          if (rm) {
            rm.set(rId, (rm.get(rId) ?? 0) + 1);
          } else if (pRegion[pid] === 0 || pRegion[pid] === rId) {
            pRegion[pid] = rId;
            pRegionCnt[pid]++;
          } else {
            const m = new Map<number, number>();
            m.set(pRegion[pid], pRegionCnt[pid]);
            m.set(rId, 1);
            multiRegion.set(pid, m);
          }
        }
        const sId = part.schoolEntityId[i];
        if (sId > 0) {
          const sm = multiSchool.get(pid);
          if (sm) {
            sm.set(sId, (sm.get(sId) ?? 0) + 1);
          } else if (pSchool[pid] === 0 || pSchool[pid] === sId) {
            pSchool[pid] = sId;
            pSchoolCnt[pid]++;
          } else {
            const m = new Map<number, number>();
            m.set(pSchool[pid], pSchoolCnt[pid]);
            m.set(sId, 1);
            multiSchool.set(pid, m);
          }
        }
      }
    }

    const pickMode = (m: Map<number, number>): number => {
      let bestKey = 0;
      let bestCnt = -1;
      for (const [k, c] of m) {
        if (c > bestCnt) {
          bestCnt = c;
          bestKey = k;
        }
      }
      return bestKey;
    };

    const unnamedMap = new Map<number, string>(payload.unnamedPersonCodeEntries ?? []);
    const stmt = db.prepare("INSERT INTO persons VALUES (?,?,?,?,?,?,?,?,?,?)");
    for (let pid = 1; pid <= pCount; pid++) {
      const uidInt = payload.personEntityUids[pid];
      const uid = `p_${(uidInt >>> 0).toString(16).padStart(8, "0")}`;
      const nId = payload.personNameIds[pid] ?? 0;
      const rm = multiRegion.get(pid);
      const rId = rm ? pickMode(rm) : pRegion[pid];
      const sm = multiSchool.get(pid);
      const psId = sm ? pickMode(sm) : pSchool[pid];
      const cohort = payload.personCohorts[pid] ?? 0;
      const minY = pMinY[pid];
      const maxY = pMaxY[pid];
      const cnt = pCnt[pid];
      const pDisplay = nId > 0 ? payload.names[nId].trim() : (unnamedMap.get(pid) ?? "");
      stmt.run([
        pid,
        uid,
        uidInt,
        pDisplay,
        rId > 0 ? payload.regions[rId] : null,
        psId > 0 ? psId : null,
        cohort > 0 ? cohort : null,
        minY > 0 ? minY : null,
        maxY > 0 ? maxY : null,
        cnt,
      ]);
    }
    stmt.free();
  }

  // Insert dictionaries
  postProgress("正在写入字符串词典…", 32);
  const insertDict = (table: string, arr: string[]) => {
    const stmt = database.prepare(`INSERT INTO ${table} VALUES (?, ?)`);
    for (let i = 1; i < arr.length; i++) {
      stmt.run([i, arr[i]]);
    }
    stmt.free();
  };
  insertDict("_d_region", payload.regions);
  insertDict("_d_grade", payload.grades);
  insertDict("_d_result", payload.results);
  insertDict("_d_province_award", payload.provinceAwards);
  insertDict("_d_school", payload.schools);
  insertDict("_d_name", payload.names);

  // Insert _records across all 5 partitions
  const totalRows = payload.partitions.reduce((acc, p) => acc + p.count, 0);
  let inserted = 0;
  const noticeIds = payload.notices.map((n) => n.id);
  const recStmt = db.prepare(
    "INSERT INTO _records VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
  );

  for (const p of payload.partitions) {
    const pcMap = new Map<number, string>(p.participantCodeEntries);
    const n = p.count;
    for (let i = 0; i < n; i++) {
      const nIdx = p.noticeIdx[i];
      const sIdx = p.sourceIndex[i];
      const sfId = nsSourceFileId.get((nIdx << 8) | sIdx) ?? 0;
      const nm = p.nameId[i];
      const rg = p.regionId[i];
      const sc = p.schoolId[i];
      const gr = p.gradeId[i];
      const rs = p.resultId[i];
      const aw = p.awardLevel[i];
      const scoreVal = p.score[i];
      const rk = p.rank[i];
      const pa = p.provinceAwardId[i];

      recStmt.run([
        noticeIds[nIdx],
        p.rowNumber[i],
        sIdx,
        sfId,
        nm > 0 ? nm : null,
        rg > 0 ? rg : null,
        sc > 0 ? sc : null,
        gr > 0 ? gr : null,
        rs > 0 ? rs : null,
        aw > 0 ? aw : null,
        Number.isNaN(scoreVal) ? null : scoreVal,
        rk > 0 ? rk : null,
        pa > 0 ? pa : null,
        pcMap.get(i) ?? null,
        p.schoolEntityId[i] > 0 ? p.schoolEntityId[i] : null,
        p.personEntityId[i] > 0 ? p.personEntityId[i] : null,
      ]);

      inserted++;
      if ((inserted & 65535) === 0) {
        const pct = 35 + Math.round((inserted / Math.max(1, totalRows)) * 50);
        postProgress(
          `正在构建内存 SQLite 表 (${inserted.toLocaleString("zh-CN")} / ${totalRows.toLocaleString("zh-CN")})…`,
          pct
        );
      }
    }
  }
  recStmt.free();
  db.run("COMMIT;");

  postProgress("正在创建查询视图与索引…", 90);
  db.run(`
    CREATE INDEX idx_rec_notice ON _records(notice_id);
    CREATE INDEX idx_rec_name ON _records(name_id);
    CREATE INDEX idx_rec_school ON _records(school_dict_id);
    CREATE INDEX idx_rec_school_entity ON _records(school_id);
    CREATE INDEX idx_rec_person_entity ON _records(person_id);
    CREATE INDEX idx_persons_name ON persons(name);
    CREATE INDEX idx_schools_norm ON schools(norm_name);
    CREATE VIEW records AS
      SELECT
        r.notice_id,
        r.row_number,
        r.source_index,
        r.source_file_id,
        dn.v AS name,
        dr.v AS region,
        ds.v AS school,
        dg.v AS grade,
        dres.v AS result,
        r.award_level,
        r.score,
        r.rank,
        dpa.v AS province_award,
        r.participant_code,
        r.school_id,
        r.person_id
      FROM _records AS r
      LEFT JOIN _d_name AS dn ON dn.id = r.name_id
      LEFT JOIN _d_region AS dr ON dr.id = r.region_id
      LEFT JOIN _d_school AS ds ON ds.id = r.school_dict_id
      LEFT JOIN _d_grade AS dg ON dg.id = r.grade_id
      LEFT JOIN _d_result AS dres ON dres.id = r.result_id
      LEFT JOIN _d_province_award AS dpa ON dpa.id = r.province_award_id;
    CREATE VIEW record_provenance AS
      SELECT
        r.notice_id,
        r.row_number,
        r.source_index,
        r.source_file_id,
        r.name,
        r.region,
        r.school,
        r.grade,
        r.result,
        r.award_level,
        r.score,
        r.rank,
        r.province_award,
        r.participant_code,
        r.school_id,
        r.person_id,
        sc.uid AS school_uid,
        pe.uid AS person_uid,
        n.subject,
        n.series,
        n.year,
        n.stage,
        n.title AS notice_title,
        n.url AS notice_url,
        n.publication_status,
        s.provenance,
        s.reprint_url,
        s.related_notice_url,
        s.source_note,
        f.url AS source_url,
        f.archive_member,
        f.processing_method,
        f.processing_note
      FROM records AS r
      LEFT JOIN schools AS sc ON sc.id = r.school_id
      LEFT JOIN persons AS pe ON pe.id = r.person_id
      JOIN notices AS n ON n.id = r.notice_id
      JOIN notice_sources AS s ON s.notice_id = r.notice_id AND s.source_index = r.source_index
      JOIN source_files AS f ON f.id = r.source_file_id;
    ANALYZE;
  `);

  postProgress("SQLite-WASM 就绪", 100);
}

function handleQuery(sql: string) {
  if (!db) {
    throw new Error("SQLite-WASM 引擎尚未就绪");
  }
  const t0 = performance.now();
  const results = db.exec(sql);
  const elapsedMs = Math.round(performance.now() - t0);
  if (results.length === 0) {
    return { columns: [], rows: [], elapsedMs, rowCount: 0 };
  }
  const last = results[results.length - 1];
  const columns = last.columns;
  const rows: Record<string, unknown>[] = last.values.map((vals) => {
    const obj: Record<string, unknown> = {};
    for (let i = 0; i < columns.length; i++) {
      obj[columns[i]] = vals[i];
    }
    return obj;
  });
  return { columns, rows, elapsedMs, rowCount: rows.length };
}

self.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data;
  try {
    if (msg.type === "init") {
      await handleInit(msg.payload);
      self.postMessage({ type: "ok", id: msg.id });
    } else if (msg.type === "query") {
      const res = handleQuery(msg.sql);
      self.postMessage({ type: "ok", id: msg.id, result: res });
    }
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    self.postMessage({ type: "error", id: msg.id, error });
  }
};
