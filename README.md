# OlympiadDatabase · 中国五大学科竞赛数据库

<p align="center">
  <strong>中国中学生数学、物理、化学、生物学与信息学竞赛公开成绩、获奖名单与来源溯源数据库（1956–2027）</strong>
</p>

<p align="center">
  <img alt="Records" src="https://img.shields.io/badge/Records-1%2C193%2C565-09090b?style=flat-square" />
  <img alt="Notices" src="https://img.shields.io/badge/Notices-736-18181b?style=flat-square" />
  <img alt="Time Span" src="https://img.shields.io/badge/Years-1956--2027-27272a?style=flat-square" />
  <img alt="Subjects" src="https://img.shields.io/badge/Subjects-5%20%E5%AD%A6%E7%A7%91-3f3f46?style=flat-square" />
  <img alt="Web" src="https://img.shields.io/badge/Web-React%20%2B%20DuckDB--WASM-0284c7?style=flat-square" />
</p>

本项目系统收集并结构化整理中国中学生**数学、物理、化学、生物学、信息学**五大基础学科奥林匹克竞赛公开发布的参赛、成绩、获奖、评级与晋级数据。收录范围涵盖地方与省级赛事、联赛、全国决赛、专项赛、选拔赛与国家集训队，以及国际赛事（IMO / IPhO / IChO / IBO / IOI / EGMO / APhO / IMChO 等）公开发布的中国选手记录。

---

## 目录

- [核心特性与在线 Web 平台](#核心特性与在线-web-平台)
- [数据规模与覆盖概览](#数据规模与覆盖概览)
- [仓库结构](#仓库结构)
- [SQLite 数据库与溯源模型](#sqlite-数据库与溯源模型)
- [原始 JSON 格式与数据口径](#原始-json-格式与数据口径)
- [本地运行与开发指南](#本地运行与开发指南)
- [扫描件 OCR 流水线](#扫描件-ocr-流水线)

---

## 核心特性与在线 Web 平台

除本地 [SQLite 数据库](olympiads.sqlite3) 与结构化 JSON 数据外，本项目在 [`web/`](web/) 目录下提供了纯静态前端分析平台，基于 **React 19 + Vite + Tailwind CSS v4 + DuckDB-WASM** 构建，在浏览器端直接加载按学科切分的 Parquet 数据（总计约 11.4 MiB），无需后端服务器即可完成百万级记录的毫秒级分析：

| 模块 | 功能说明 |
| --- | --- |
| **多维检索** | 支持按姓名（模糊 / 精确）、学校（含别名提示）、省份、学科、赛事系列、年份、阶段与奖级联合筛选；支持点击任意记录打开**来源溯源抽屉**与**实体关系图谱**。 |
| **实体关系图谱** | 在浏览器内即时构建个人与学校的关系网络，支持同校别名聚合、历届获奖轨迹与同校校友 / 队友关联探索。 |
| **积分排行榜** | 内置学校与个人积分榜，基于「主线锚定幂律（$\beta=0.60$）+ Horvitz-Thompson 分省修正 + 非主线等值校准（PAVA）」计算客观单场含金量，采用同赛事跨年 $1/k$ 调和累加，默认开启**全五科平衡对齐**（支持切换原始累计）及退役衰减系数（$\lambda \in \{0.70, 0.80, 0.85, 0.90\}$），并可按学科与省份过滤。 |
| **公告库与统计覆盖** | 浏览全部 736 份已登记公告的发布机构、入库状态与待处理问题（`notice_issues`），查看分年份、分学科的数据覆盖热力与汇总统计。 |
| **浏览器内 SQL 控制台** | 开放 DuckDB-WASM SQL 工作台，可直接针对已挂载的 Parquet 视图编写并执行自定义分析查询。 |

仓库已配置 [GitHub Actions 工作流](.github/workflows/deploy-web.yml)，推送至 `main` 分支后自动从 `data/` 与 `sources/` 重建 SQLite、导出静态 Parquet/JSON 资产并部署至 GitHub Pages 与 Cloudflare Pages。

---

## 数据规模与覆盖概览

> 统计快照截至 **2026 年 12 月 5 日**（对应 [`web/public/data/meta/manifest.json`](web/public/data/meta/manifest.json)）：
> - **逐人记录**：`1,193,565` 条（去重姓名 `472,963` 个，学校条目 `38,880` 个）
> - **已登记公告**：`736` 份（`699` 份已完整收录 `collected`，`29` 份部分收录 `partial`，`8` 份待解析 `pending`）
> - **来源文件**：`2,101` 个网页、附件或压缩包成员
> - **时间跨度**：`1956–2027`（最早为 1956 年上海市中学生数学竞赛；最新含已公开或据 2026 年全国决赛提取的 2027 年国家集训队名单）

### 分学科统计与官方入口

| 学科 | 记录数 | 公告数 | 年份跨度 | 主要官方与档案入口 |
| --- | ---: | ---: | :---: | --- |
| **数学** | 34,643 | 117 | 1956–2027 | [中国数学会 · 数学竞赛](https://www.cms.org.cn/competition.html)、[IMO 中国队个人成绩](https://www.imo-official.org/results/individual/country/CHN/) |
| **物理** | 307,321 | 212 | 1986–2027 | [全国中学生物理竞赛网](https://cpho.pku.edu.cn/)、[江苏省物理学会](https://www.jsphys.org.cn/list_5/)、[浙江省物理学会](https://zjps.zju.edu.cn/88834/list.htm)、[IPhO Unofficial 中国队档案](https://ipho-unofficial.org/countries/CHN/individual) |
| **化学** | 225,759 | 127 | 1987–2027 | [中国化学会 · 通知公告](https://www.chemsoc.org.cn/notice/)、[IChO 中国队成绩档案](https://www.icho-official.org/results/country_info.php?country=China%2C%20People%27s%20Republic%20of) |
| **生物学** | 232,512 | 96 | 1993–2027 | [中国动物学会](https://www.czs.org.cn/swjs/swjs/index.html)、[中国植物学会 · 联赛](http://www.botany.org.cn/swxjs/swxls/) / [竞赛](http://www.botany.org.cn/swxjs/swxjs_56644/)、[IBO 官方成绩册](https://www.ibo-info.org/en/info/results-reports.html) |
| **信息学** | 393,330 | 184 | 1984–2027 | [CCF NOI 获奖名单公示](https://noi.ccf.org.cn/hjmd/mdgs/)、[各省新闻](https://noi.ccf.org.cn/gs/xw/)、[IOI 中国队个人成绩](https://stats.ioinformatics.org/results/CHN) |

五大学科的国家集训队公示名单亦同步采集自[中国科协名单公示平台](https://www.cyscc.org/#/gs/competition)。

### 重点覆盖与历史校对说明

- **国家集训队（2020–2027）**：依据对应年份国内决赛官方名单与选拔规则补录及归档（含 2027 年物理/生物/信息学各 50 人、2025 年多科补录、2024/2023/2022 年国际赛对应集训队归档调整，以及 2023 年 NOI 集训队跳号 `CCF-NOI22-048` 核实补齐）。
- **国际与洲际赛事**：IMO、IPhO（回溯至 1986 年，含 2020 年独立赛事 IdPhO）、IChO（回溯至 1987 年）、IBO（回溯至 1993 年，并逐页复核 1994/1995/1996/1999/2009 官方 PDF）、IOI、EGMO（2023–2026）、APhO（2014、2016–2019、2022–2026）、IMChO（2025–2026）。
- **早期史料与历史回填**：已从校史、人物报道及《人民日报》等史料补录 1956–1979 年数学竞赛（16 条）与 1984–1997 年早期信息学/数学竞赛（25 条）；已通过中国科协 2007–2009 公示与历史存档恢复 2003–2018 年多届全国赛、联赛与分省名单。
- **CSP-J/S 覆盖口径**：仅检查并采集**第二轮认证评级名单**；第一轮成绩、晋级名单及通知不作补采，已发现的首轮公告保留作为来源记录（`out_of_scope`）。

<details>
<summary><strong>展开查看各年份与专项核对明细</strong></summary>

- **2027 年集训队**：物理、生物学和信息学国家集训队各补录 50 条，依据 2026 年国内决赛官方名单提取（信息学按官方名单“集训队”列筛选，物理和生物学按金牌前 50 名提取并核验界线与分省统计）。
- **2025 年集训队**：物理和数学国家集训队分别补录 50 条和 60 条；生物学和信息学各补录 50 条；第 57 届 IChO 国家集训队补录 50 条并依据[中国化学会第 38 届决赛获奖名单](https://www.chemsoc.org.cn/notice/a6182.html)逐人校对姓名、学校和地区。
- **2022–2024 年集训队**：2024 年物理/生物/信息学各补录 50 条；2023 年数学补录 60 条、生物 50 条、信息学 50 条（并核实补齐跳号缺失的 `CCF-NOI22-048` 山东省肥城海亮外国语学校时庆钰），2022 年物理决赛产生的集训队归入 2023 年国际赛；2022 年数学补录 60 条、生物与信息学各 50 条，2021 年物理决赛产生的 50 人集训队归入 2022 年国际赛；2020 与 2021 年数学国家集训队各补录 60 条。
- **2022 年化学初赛复核**：按原 PDF 文字层复核重庆（205）、广东（719）、吉林（137）和辽宁（278）赛区，修正辽宁 5 条误记奖级；补录陕西（204）、天津（54）及海南二三等奖（17）；黑龙江二三等奖线索已登记（原图链失效）。
- **数学决赛与联赛**：决赛收录 2013–2026 年（含 2019 年通过 15 张完整名单图核对补录的 24 名港澳及海外选手，合计 403 条）；2018 年联赛一等奖覆盖 31 个省级赛区，2021 年起持续收录联赛名单；2012 年浙江赛区补录冬令营入围及一、二等奖共 1,244 条。
- **信息学历史恢复**：NOI 全国赛 2002–2026 年均有正式选手获奖名单（2011 年从 [CCF 网页存档](https://web.archive.org/web/20121015153825id_/http://download.noi.cn/2012/CCF%20NOI2011.html)恢复 221 条）；CSP-J/S 第二轮评级覆盖 2019–2026 年；NOIP 2010（943 条）和 2011（945 条）提高组一等奖覆盖全部 28 个赛区；NOIP 2018 从 CCF 六份附件 Wayback 快照恢复全国名单 16,707 条；NOIP 2019 依[官方公告](https://www.noi.cn/xw/2019-08-16/715365.shtml)暂停；CTSC 2012（83 条）及 [CTSC 2013](https://www.noi.cn/hjmd/mdgs/2013/2013-04-12/710349.shtml)（49 条获奖 + 29 条未获奖成绩）已恢复。
- **物理 / 生物 / 化学早期国内赛**：2007–2008 年通过中国科协[2007–2008](https://xiaoxiaotong.org/News/noticleView.aspx?AID=2744)、[2008–2009](https://www.xiaoxiaotong.org/News/ArticleView.aspx?AID=4118) 年度公示补录五科数据（核实生僻姓氏“𧨿越”并修正新疆归属）；2012 年物理决赛补录文字转载 279 条（与安徽 7 人省级公告交叉核对），2012 年生物决赛补录 38 金 2 银 3 铜；2016 年化学初赛收录 29 赛区一等奖，2017 年化学初赛收录 30 赛区附件（注：官方贵州链接实际指向第 29 届名单）。

</details>

---

## 仓库结构

```text
OlympiadDatabase/
├── data/                        # 按 <subject>/<year>/<notice>.json 存放的结构化采集结果
├── sources/                     # 采集配置、覆盖清单与溯源元数据
│   ├── coverage.json            # 全量公告覆盖清单（链接、机构、状态、记录数）
│   ├── catalogs.json            # 联合主办方及省市目录抓取配置
│   ├── extra.json               # 独立赛事与单篇补充公告登记
│   ├── notice_provenance.json   # 公告与实际来源的溯源标记（primary / reprint 等）
│   ├── file_processing.json     # 扫描件、复核图及特殊文件的处理步骤备注
│   └── ocr_layouts.json         # 扫描件 OCR 版面列线、字段映射与核验配置
├── scripts/                     # 采集、建库、OCR 与静态资产导出脚本
│   ├── collect.py               # 自动化发现与解析网页/PDF/Excel/CSV/ZIP/RAR
│   ├── build_database.py        # 从 data/ 与 sources/ 全量重建 olympiads.sqlite3
│   ├── scoring.py               # 主线锚定幂律与非主线等值校准的科学积分测算模型
│   ├── export_web_data.py       # 导出列存二进制分区、排行榜与元数据至 web/public/data/
│   ├── ocr_pdf.py               # 基于 PP-OCRv6 + ONNX Runtime 的扫描件表格识别
│   ├── ocr_tables.py            # 表格线划分、单元格纠斜与坐标映射
│   ├── parsers.py               # 各学科多格式名单解析器
│   ├── sources.py               # 目录配置与发现逻辑
│   └── source_files.py          # 来源文件哈希、镜像与处理记录工具
├── web/                         # React + Vite + DuckDB-WASM 纯静态前端应用
├── tests/                       # 单元测试（test_ocr_tables.py）
├── olympiads.sqlite3            # 由 build_database.py 生成的本地 SQLite 查询库
├── requirements.txt             # 核心采集与解析依赖
├── requirements-ocr.txt         # OCR 识别专用依赖（RapidOCR / ONNX Runtime / OpenCV）
└── requirements-web.txt         # Web 静态 Parquet 导出依赖（DuckDB）
```

---

## SQLite 数据库与溯源模型

使用只读模式打开本地数据库：

```sh
sqlite3 -readonly olympiads.sqlite3
```

### 核心表与视图

| 表 / 视图 | 说明 |
| --- | --- |
| `notices` | 官方公告元数据：学科、赛事系列、年份、届次、阶段、发布日期与采集状态 |
| `source_files` | 实际获取的网页、文件、API 响应及压缩包成员（含原件链接、处理方式、备注与校验值） |
| `records` | 公告内的逐条参赛/获奖记录，通过 `source_file_id` 关联来源文件 |
| `notice_sources` | 公告与来源文件的多对多关系，保留来源索引、附件标签、提取行数、转载链接与来源备注 |
| `record_provenance` | 逐条结果查询视图，一次查询即可获取赛事、公告、实际来源、转载链接与处理方式 |
| `source_file_mirrors` | 原件与用于复核或备用的镜像版本之间的关联 |
| `notice_issues`、`catalog_errors` | 尚待处理的附件及目录采集异常记录 |

### 来源标记（`provenance`）与异常分类

[`sources/notice_provenance.json`](sources/notice_provenance.json) 按公告链接和实际来源链接维护溯源分类，重建数据库时自动回填至 `notice_sources.provenance` 与 `record_provenance.provenance`：

| 来源标记 | 含义 |
| --- | --- |
| `primary` | 已核实为直接发布来源（主办方官网或官方公示平台） |
| `archived_primary` | 从网页存档（如 Wayback Machine）恢复的直接发布来源，保留快照链接与原地址 |
| `reprint` | 从第三方转载文件、图片或网页取得名单 |
| `reprint_verified` | 转载用于确认名单成员，个人字段已用直接发布来源核对 |
| `secondary_archive` | 来自第三方赛事档案（如国际赛非官方统计站） |
| `unclassified` | 现有资料尚未标记来源类别 |

- `notice_issues.category` 支持筛选：`access`（访问失败）、`ocr`（待 OCR）、`parse`（待调整文字或表格解析）、`format`（文件格式问题）、`source`（来源不符）、`review`（待核对）、`cache_miss`（离线缺少本地副本）、`out_of_scope`（无需补采的 CSP-J/S 第一轮公告）。
- `source_files.method_basis` 中，`recorded` 表示采集时明确记录或从处理记录确认，`inferred` 表示按历史来源的文件类型和采集流程回填，`unknown` 表示提取方式缺少记录。[`sources/file_processing.json`](sources/file_processing.json) 保存了扫描件、复核图及其他已确认来源的具体处理步骤。

### 常用查询示例

按公告统计使用转载来源的记录数：

```sql
SELECT n.year, n.title, s.provenance, SUM(s.row_count) AS result_count
FROM notice_sources AS s
JOIN notices AS n ON n.id = s.notice_id
WHERE s.provenance IN ('reprint', 'reprint_verified')
GROUP BY n.id, s.provenance
ORDER BY n.year, n.title;
```

查询 2026 年浙江物理扫描件通过 OCR 识别的获奖记录及来源备注：

```sql
SELECT r.name, r.result, n.url AS notice_url, f.url AS file_url, f.processing_note
FROM records AS r
JOIN notices AS n ON n.id = r.notice_id
JOIN source_files AS f ON f.id = r.source_file_id
WHERE n.subject = 'physics' AND n.year = 2026
  AND r.region = '浙江' AND f.processing_method = 'ocr'
ORDER BY r.row_number
LIMIT 10;
```

---

## 原始 JSON 格式与数据口径

[`data/`](data/) 下的每份公告 JSON 包含四个顶层字段：

| 字段 | 含义 |
| --- | --- |
| `event` | 学科、赛事系列、年份、届次、阶段、发布机构、公告链接、发布日期和公示状态 |
| `sources` | 实际使用的网页、附件或压缩包成员（`url`、`archive_member` 等）及各自提取的记录数 |
| `records` | 姓名、地区、学校、年级、原始结果、统一奖项等级、成绩、名次和 `source_index` |
| `issues` | 当前公告中无法下载或自动解析的附件及具体原因 |

### 字段约定

- **`source_index` & `row_number`**：`source_index` 从 `0` 开始，对应 `sources` 数组下标；`records.row_number` 从 `1` 开始，表示该条记录在公告 JSON 中的位置。缺失字段记为 `null`。
- **奖项标准化**：`result` 保留公告原文，`award_level` 将金/银/铜及一/二/三等奖统一映射为 `1`、`2`、`3`。部分地方公告同时刊出省奖时，原文另存于 `province_award`。部分化学历史名单将奖项编码于证书前缀中，采集时按官方对应关系还原奖级。
- **成绩、名次与编号**：`score` 与 `rank` 仅提取公告明确给出的总分与名次；`participant_code` 保存公开的准考证号或名单编号。若公告仅提供编号，姓名留空，每条记录至少包含姓名或编号之一。
- **版本与去重**：公示（`provisional`）、正式发布（`published`）与更正（`corrected`）均独立保留，状态记于 `publication_status`。同一选手可能出现在多个阶段或版本的公告中，跨文件统计时请按所需阶段与发布版本筛选。

---

## 本地运行与开发指南

### 环境要求

- **Python 3.10+**
- **Poppler**：提供 `pdftotext`（文本解析）以及 `pdftoppm`、`pdfinfo`（OCR 栅格化）
  - macOS：`brew install poppler`（系统自带 `bsdtar` 用于解压 RAR/ZIP）
  - Debian / Ubuntu：`sudo apt install poppler-utils libarchive-tools`
- **Node.js 22+ & pnpm**（仅需本地开发或构建 `web/` 前端时安装）

### 1. 数据采集（`scripts/collect.py`）

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt

# 运行全量采集
.venv/bin/python scripts/collect.py

# 按年份与学科限定范围（支持重复传参）
.venv/bin/python scripts/collect.py --year 2025 --subject math --subject physics
```

常用参数：
- `--incremental`：保留已完整收录的数据，仅采集新公告并复跑 `pending` / `partial` 公告
- `--discover-only`：仅发现公告并更新 [`sources/coverage.json`](sources/coverage.json)
- `--reuse-cache`：补抓本地 `.olympiad-cache/` 中缺失的资料
- `--offline`：完全离线使用 `.olympiad-cache/` 复跑解析
- `--output <DIR>`：指定独立输出目录

> PDF 默认先使用 Poppler 提取文本，必要时借助 `pdfplumber` 检查文字层与表格。纯图像或无文字层 PDF 会被标记为 `ocr`；有文字层但无法匹配名单行时标记为 `parse`。

### 2. 重建 SQLite 数据库

手工补录 JSON 或更新 [`sources/file_processing.json`](sources/file_processing.json)、[`sources/notice_provenance.json`](sources/notice_provenance.json) 后，可直接从本地 `data/` 与 `sources/` 重建 [`olympiads.sqlite3`](olympiads.sqlite3)，无需重新联网下载：

```sh
.venv/bin/python scripts/build_database.py
```

### 3. 启动 Web 前端与导出 Parquet 资产

```sh
# 安装 DuckDB 导出依赖并生成 web/public/data/
.venv/bin/python -m pip install -r requirements-web.txt
.venv/bin/python scripts/export_web_data.py

# 安装前端依赖并启动本地开发服务器
cd web
pnpm install
pnpm dev
```

其他常用前端命令（在 `web/` 目录下执行）：`pnpm typecheck`（类型检查）、`pnpm build`（生产构建）、`pnpm preview`（预览构建产物）。

---

## 扫描件 OCR 流水线

[`scripts/ocr_pdf.py`](scripts/ocr_pdf.py) 使用 **PP-OCRv6 small + ONNX Runtime** 在本地 CPU 上识别扫描版 PDF 名单，版面规则统一配置于 [`sources/ocr_layouts.json`](sources/ocr_layouts.json)。

### 安装依赖与运行预设

```sh
.venv/bin/python -m pip install -r requirements-ocr.txt

# 识别 2026 浙江物理预设
.venv/bin/python scripts/ocr_pdf.py --preset cpho-2026-zhejiang \
  --output .olympiad-cache/ocr/cpho-2026-zhejiang-review.json

# 识别 2021 生物学联赛两个入口并逐字段交叉比对
.venv/bin/python scripts/ocr_pdf.py --preset cnbo-2021 \
  --output .olympiad-cache/ocr/cnbo-2021-review.json
.venv/bin/python scripts/ocr_pdf.py --preset cnbo-2021-notice \
  --compare-to .olympiad-cache/ocr/cnbo-2021-review.json \
  --output .olympiad-cache/ocr/cnbo-2021-notice-review.json
```

### 预设处理与人工核对流程

- **版面与纠斜**：预设默认从采集缓存读取原附件（也可直接传入本地 PDF 路径），按页纠斜后依据表格线切分单元格，保留跨多行印刷的学校名称；支持重复传参 `--page` 调试特定页码（如 `--page 3 --page 9`）。
- **字段校验**：浙江物理按左/右栏顺序读取，结合已核对序号区间确定奖级并校验编号末三位；生物学直接识别奖项单元格并支持多版本按序号比对。
- **人工复核**：核对输出 JSON 时优先检查 `reference_sha256_match` 与 `summary` 中的缺号、重号、奖级人数与异常页，再依据每行 `warnings` 定位低置信度字段（坐标 `page`、`panel` 与 `bbox` 以纠斜后页面左上角为原点，范围 `0`–`1`）。核对无误后再并入 `data/`。

### 通用模式调试新扫描件

```sh
# 通用模式默认识别第 1 页并输出文字框与置信度（--all-pages 识别整份附件）
.venv/bin/python scripts/ocr_pdf.py scan.pdf --page 1 \
  --rotate 90 --crop 0.05 0.10 0.95 0.90 \
  --column name 0.00 0.30 --column school 0.30 0.75 --column award 0.75 1.00 \
  --output .olympiad-cache/ocr/review.json
```

### 运行单元测试

```sh
.venv/bin/python -m unittest discover -s tests
```
