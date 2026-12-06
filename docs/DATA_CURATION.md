# 数据整理与采集指南（Data Curation Guide）

本文档沉淀本项目在补齐、核验与维护中国五大学科竞赛数据过程中的实战经验与硬性规范。凡涉及新增/修改 `data/` 或 `sources/` 数据的 Agent，开始前必须完整阅读。

---

## 1. 数据入库与元数据标记规范（必查）

每新增或修改任何 `data/<subject>/<year>/*.json`，**必须同步更新以下三份元数据文件**，否则会导致入库失败或溯源丢失：

1. **`sources/coverage.json`**：登记公告 URL、发布机构、数据文件路径、记录数、状态（`collected` / `partial` / `pending`）及已知 `issues`。
2. **`sources/notice_provenance.json`**：**必须是二层映射 `{ "<notice_url>": { "<source_url>": "<provenance>" } }`**。
   - 合法值：`primary`、`archived_primary`、`reprint`、`reprint_verified`、`secondary_archive`。
   - **常见踩坑**：切勿写成 `{"<notice_url>": {"provenance": "..."}}`，`scripts/build_database.py` 无法匹配该格式，会静默落成 `unclassified`。
   - 若标为 `reprint` 或 `reprint_verified`，必须确保关联了 `reprint_url`（遵守 SQLite `CHECK` 约束）。
3. **`sources/file_processing.json`**：追加数组元素，包含 `url`、`file_name`、`method`（如 `pdf_text`、`html_table`、`html_text`、`xlsx_xml`、`spreadsheet`、`doc_text`、`image_transcription`）和详细的 `processing_note`，这样入库后 `source_files.method_basis` 才会记为 `recorded`。

### 入库验收命令（每次提交前必跑）
```bash
python3 scripts/build_database.py
sqlite3 -readonly olympiads.sqlite3 "
  SELECT provenance, COUNT(*), SUM(row_count)
  FROM notice_sources GROUP BY provenance;
  SELECT COUNT(*) AS catalog_errors FROM catalog_errors;
"
```
- 确认 `build_database.py` 零报错、`catalog_errors = 0`，且本次新增公告的 `notice_sources.provenance` 已准确生效（未落成 `unclassified`）。
- **不要把二进制 `olympiads.sqlite3` 提交进 git**，只提交 `data/` 和 `sources/` 等文本改动。

---

## 2. 扫描件与图片处理铁律（多模态直读）

- 遇到扫描版 PDF、公示截图或旧版 DOC 内嵌图片（如 `xiaoxiaotong.org AID=3824` 的 2006 化学决赛 DOC 内嵌 3 张 JPG），**严禁仅靠传统 OCR 脚本草草提取**。
- 正确做法：将 PDF 渲染为高清图片或提取原图，直接用 `read_file` **多模态逐页识读**。
- 若图片数量多（如 2020 数学联赛 21 省区共 1,418 条），按省/页分片并行派生多个只读识图助手分组转录，再由主手合并。
- 每张图/每个省必须核验：**提取条数 == 序号总数**；若原件附带奖级或年级汇总表，必须核对各档人数完全吻合。
- 在 `sources/file_processing.json` 中将 `method` 记为 `image_transcription`，并在 `processing_note` 写明多模态识读与核对依据。

---

## 3. 竞赛口径与字段约定

- **国家集训队归档年份**：按**对应国际赛年份**归档（例如 2026 年国内决赛产生的 2027 年国家集训队归入 `2027`）。
- **避免 `notices.url` 唯一键冲突**：若集训队或派生名单复用上一年决赛的公告 URL，给 `event.url` 添加 `#selection` 后缀（同时在 `notice_provenance.json` 中使用带 `#selection` 的外层键）。
- **集训队人数边界**：数学通常 60 人，物理/化学/生物/信息学通常 50 人；遇到分数线压线并列（如 2013 NOI 产生 2014 集训队 52 人）须按官方规则与分省统计核实。
- **转载升级 `reprint_verified`**：当官方决赛原表按拼音/省份排序、无法直接截取前 50 名时（典型如 2019、2021–2025 IChO 集训队），先通过公开转载确认入选名单，再用库中对应上一年官方决赛名单逐人核对姓名、学校和省份，核对无误后标为 `reprint_verified`。
- **CSP-J/S 口径**：
  - 只补采**第二轮认证评级名单**；第一轮成绩/晋级通知按口径属 `out_of_scope`，保留作来源记录但无需补采。
  - 2025 年起 CCF 将“一/二/三等”改称“一/二/三级”，需规范映射为 `award_level = 1/2/3`，其他评级代码（`B`/`B1`/`B3`/`B4`/`C`/`D`/`E`/`E6` 等）保持 `award_level = null`。
- **历史客观空白（勿误判为漏采）**：
  - 国际赛未参赛/延期：IMO 1998、IPhO 2003、IPhO 2020（对应 IdPhO 2020）、IChO 2005、IBO 2022、APhO 2001/2003/2010/2021；中国队自 2023 年起首次参加 EGMO。
  - 国内赛：2019 年 NOIP 暂停；2022 年 CSP-J/S（21 省）与 NOIP（19 省）受疫情影响省区偏少。

---

## 4. 数据源地图与已知死胡同（减少无效试错）

### 高价值官方入口
- **中国数学会 (`cms.org.cn`)**：2022 年起集中公示 CMO 与数学联赛省一附件（注意部分年份官网正文仅指引至微信公众号，无直链附件）；省二、省三等奖由各省分散发布，高成功率官方直链包括：辽宁 `msln.org.cn`、天津 `tms.nankai.edu.cn`、宁夏 `sxtj.nxu.edu.cn`、河南 `hast.net.cn`、甘肃 `gsms.org.cn`、四川 `139.155.71.72`、广东 `math.sysu.edu.cn`、山东 `sdmsmath.sdu.edu.cn`、湖南 `hnssxxh.org.cn`（部分总表含省一，入库时须过滤省一避免与全国省一名单重复）。
- **中国物理学会 (`cpho.pku.edu.cn` / `cps-net.org.cn`)**：`cpho.pku.edu.cn` 主要覆盖 2013 年起；`cps-net.org.cn` 含 2013 年起 APhO 赛后报道；省学会（如江苏 `jsphys.org.cn`、浙江 `zjps.zju.edu.cn`）常有更全的省赛名单。
- **中国化学会 (`chemsoc.org.cn/notice/`)**：2015/2016/2018 及 2019 起决赛名单较全；2012/2013/2014/2017 决赛官网仅发获奖统计新闻、无个人名单。
- **中国动物学会 / 植物学会 (`czs.org.cn` / `botany.org.cn`)**：2014 起生物决赛与联赛较全；2013 决赛两站均无名单。
- **中国计算机学会 (`noi.ccf.org.cn/hjmd/mdgs/`)**：NOI、NOIP、CSP-J/S、冬令营、APIO、女生赛主入口（NOIP 与女生赛通常在 12 月中旬发布）。
- **中国科协早期公示 (`xiaoxiaotong.org`)**：2005–2010 年的五科一手官方宝库（已挖掘 2005 生物 `AID=1742`/`1749`、2006 化学 `AID=3824`、2007–2008 `AID=2744`、2008–2009 `AID=4118`、2009–2010 `AID=6376`）。

### 已知不可用 / 有限制的入口（避免重复踩坑）
- `cyscc.org` 新版公示 API 仅保留最新一届集训队（5 个条目），无历年历史档案。
- 科协旧公示子站 `gs.cyscc.org.cn`、`cso.xiaoxiaotong.org/pride/` 已关停不可达。
- `ipho-new.org` 仅存 2024–2026 会议纪要 PDF，无历届个人成绩总表；IPhO 1986–2026 个人成绩维持 `ipho-unofficial.org`（`secondary_archive`）。
- 2022 化学初赛黑龙江二三等奖：原转载内嵌 `zizzs.com/Fup/image/202211/*.jpg` 均 404 且 Wayback 无存档，公开网页未见完整名单。
- 数学联赛青海 (`math.qhnu.edu.cn`)、吉林 (`math.nenu.edu.cn`) 附件下载需验证码（按安全规范跳过，勿绕过）；河北师大 (`hebtu.edu.cn`) 返回 403，改查高考直通车。

### 高价值补充转载源（使用后须标 `reprint` 或 `reprint_verified`）
- 高考直通车 (`gaokaozhitongche.com`)、自主选拔在线 (`zizzs.com`)：2016–2025 分省联赛/集训队汇总图与 PDF 较全。
- 仁慧书院 (`renhuiedu.cn`)、新浪博客历史存档、`mathoe.com`：2003–2012 年部分缺失的 CMO/CPhO/CChO/CNBO 决赛与省一有效补充。

---

## 5. 多 Agent 并行补齐最佳实践（Swarm / Subagent）

1. **工作区隔离 + 单点串行合入**：多个补采 worker 必须各自在独立工作区（`share` worktree）提交改动，**切忌多个 worker 同时直接编辑主工作区**，因为 `sources/coverage.json`、`sources/notice_provenance.json`、`sources/file_processing.json` 极易产生合并冲突。应由单独的 `integrator` 按验收顺序逐个 cherry-pick、手工无损合并三份 JSON 并重建 SQLite；若沙箱内 worktree 的 `git commit`/`cherry-pick` 因 `.git` 路径或权限受阻，可直接由 `verifier` 审查工作区文件、`integrator` 拷贝新增 JSON 并用脚本无损合并三份 `sources/*.json`。
2. **独立只读 `verifier` 门禁**：每个补采 commit 合入前先经只读 `verifier` 审查人数、字段、多模态识图质量、三份 `sources/*.json` 同步情况以及 `build_database.py` 构建结果，不合格直接打回原 worker 修正。
3. **模型分级调度**：Swarm/Subagent 默认统一使用 **Gemini 4 Hydrogen (Low)**（`gemini-4-hydrogen-low`，勿批量开启 Neon）；仅当 Low 不够用（如失联原件深度检索、多源交叉核验、大批量多模态识图或复杂疑难排障）时，再按需升级至 **Gemini 4 Hydrogen (Medium)**（`gemini-4-hydrogen-medium`）。
4. **按时间逆序分片**：按年份区间切片（如 2026–2027、2022–2025、2020–2021、2018–2019、2016–2017、2013–2015、2009–2012、2000–2008），互不重叠，完成后及时回收已合入的 worker 保持团队精简。
5. **多模态识图拆片上限**：单个只读识图助手最多分配 **10–12 张图**；大省（20–90 张图）必须按奖级或页段拆成多个并发助手，用完立即 `kill`，已完成的省份随完随送审，避免干等长尾拖慢整体进度。
