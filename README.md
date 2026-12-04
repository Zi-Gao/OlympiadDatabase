# OlympiadDatabase · 中国五大学科竞赛数据库

本项目整理中国中学生数学、物理、化学、生物学和信息学竞赛公开发布的参赛、成绩、获奖、评级与晋级数据。收录范围包括地方和省级赛事、联赛、全国赛、专项赛、选拔赛与国家集训队，以及国际赛事公开发布的中国选手记录。

## 数据与来源

截至 2026 年 12 月 2 日，已登记 672 个来源条目，其中 664 个已有结构化数据，共 1,179,978 条记录。最早的逐人记录为 1956 年上海市中学生数学竞赛，最新年份含已公开或据 2026 年全国决赛提取的 2027 年集训队名单。各赛事的届次和奖级覆盖见清单。

- [SQLite 数据库](olympiads.sqlite3)用于查询公告、来源文件和结果。
- [数据目录](data/)按学科、赛事年份和公告存放 JSON。文件名含赛事系列和来源链接的简短标识。
- [覆盖清单](sources/coverage.json)记录公告链接、发布机构、数据文件、记录数和采集状态。状态包括已收录（`collected`）、部分收录（`partial`）、待解析（`pending`）以及只完成发现（`uncollected`）。
- [补充目录配置](sources/catalogs.json)用于发现联合主办方及省市发布的名单，[补充公告](sources/extra.json)用于登记独立赛事或单篇公告的原始附件。

| 学科 | 记录数 | 入口 |
| --- | ---: | --- |
| 数学 | 28,976 | [中国数学会 · 数学竞赛](https://www.cms.org.cn/competition.html)、[IMO 中国队个人成绩](https://www.imo-official.org/results/individual/country/CHN/) |
| 物理 | 304,717 | [中国物理学会 · 全国中学生物理竞赛网](https://cpho.pku.edu.cn/)、[江苏省物理学会 · 学科竞赛](https://www.jsphys.org.cn/list_5/)、[浙江省物理学会 · 重要通知](https://zjps.zju.edu.cn/88834/list.htm)、[IPhO Unofficial 中国队成绩档案](https://ipho-unofficial.org/countries/CHN/individual) |
| 化学 | 223,884 | [中国化学会 · 通知公告](https://www.chemsoc.org.cn/notice/)、[IChO 中国队成绩档案](https://www.icho-official.org/results/country_info.php?country=China%2C%20People%27s%20Republic%20of) |
| 生物学 | 230,602 | [中国动物学会 · 生物竞赛](https://www.czs.org.cn/swjs/swjs/index.html)、[中国植物学会 · 生物学联赛](http://www.botany.org.cn/swxjs/swxls/)、[中国植物学会 · 生物学竞赛](http://www.botany.org.cn/swxjs/swxjs_56644/)、[IBO 官方成绩册](https://www.ibo-info.org/en/info/results-reports.html) |
| 信息学 | 391,799 | [中国计算机学会 · 获奖名单公示](https://noi.ccf.org.cn/hjmd/mdgs/)、[各省新闻](https://noi.ccf.org.cn/gs/xw/)、[IOI 中国队个人成绩](https://stats.ioinformatics.org/results/CHN) |

五科的集训队名单也从[中国科协名单公示平台](https://www.cyscc.org/#/gs/competition)采集。

2027 年物理、生物学和信息学国家集训队各补录 50 条：依据 2026 年国内决赛官方名单提取（信息学按官方名单“集训队”列筛选，物理和生物学按金牌前 50 名提取并核验界线与分省统计）。2025 年物理和数学国家集训队分别补录 50 条和 60 条，2020 与 2021 年数学国家集训队各补录 60 条。

2024 年物理、生物学和信息学国际赛国家集训队各补录 50 条：依据 2023 年国内决赛的官方名单及相应选拔说明提取，按对应国际赛年份归档。信息学按官方获奖名单中的集训队标记筛选；物理与生物学按决赛名单前 50 名提取。

2023 年国际赛国家集训队补录数学 60 条、生物学 50 条、信息学 50 条；依据 2022 年国内决赛名单和选拔说明提取。2022 年物理决赛产生的集训队从 2022 年调整归入 2023 年国际赛。信息学官方公示表跳号缺失的 `CCF-NOI22-048` 经核实为山东省肥城海亮外国语学校时庆钰，现已补齐 50 人。

2022 年国际赛国家集训队补录数学 60 条、生物学及信息学各 50 条，复用 2021 年国内决赛名单和已有 OCR 结果。2021 年物理决赛产生的 50 人集训队调整归入 2022 年国际赛。

2022 年化学初赛已按原 PDF 文字层复核重庆、广东、吉林和辽宁赛区的 205、719、137、278 条记录。辽宁有 5 条此前误记为一等奖，现已按原件更正为二等奖。广东公示的二等奖末尾两页 38 条与前文重复，另有同名同校的重复行，均依公告行数口径保留。陕西补录原 PDF 的 204 条，天津补录转载 PDF 在线提取的 54 条，海南已从带 CCS 水印的公示截图补录二三等奖 17 条；黑龙江二三等奖名单线索已登记（原图链失效）。

2025 年国际生物学和信息学奥林匹克国家集训队各补录 50 条，依据上一年国内决赛的官方获奖名单和入选规则，按对应国际赛年份归档。

2025 年第 57 届国际化学奥林匹克国家集训队补录 50 条，依据公开转载确认入选人员，并用[中国化学会第 38 届决赛获奖名单](https://www.chemsoc.org.cn/notice/a6182.html)逐人校对姓名、学校和地区。

国内赛的公告覆盖因年份和阶段而异。

1980 年以前已从校史、人物报道和报刊补录 16 条数学竞赛记录，涉及 1956 年上海、1962 年北京和成都、1964 年北京、1978 年全国八省市赛及 1979 年全国赛。1978 年和 1979 年分别收录全部 5 名和 4 名一等奖获得者，低奖级名单待查。[1956 年校史](https://www.sohu.com/a/349968251_699308)、[1978 年颁奖史料](https://www.thepaper.cn/newsDetail_forward_2665812)、[1979 年《人民日报》第三版](https://cn.govopendata.com/renminribao/1979/07/29/3/)

早期国内赛还收录了 1984 年首届全国青少年计算机程序设计竞赛、1988 年浪潮杯、1993 年和 1996 年 NOI 的部分奖项，以及 1997 年数学决赛第一名，共 25 条。[1984 年颁奖报道](https://cn.govopendata.com/renminribao/1984/08/11/2/)、[1988 年赛后报道](https://cn.govopendata.com/renminribao/1988/08/19/3/)、[1997 年选手自述](https://cn.govopendata.com/renminribao/1997/12/19/11/)

中国科协 2007–2008、2008–2009 年度公示补录了 2007 和 2008 年的物理、化学、生物学全国决赛和省级赛区一等奖、2007 和 2008 年的高中数学联赛及次年数学决赛，以及 2007 年 NOIP 一等奖和 2008 年 NOIP 提高组一等奖。两届 NOI 决赛的科协 PDF 已关联至人数和奖级一致的 CCF 名单。2007 年物理安徽 `P07皖018` 与 2008 年生物学安徽 `B081213` 均已核实并补录为生僻姓氏“𧨿越”，2008 年生物学新疆 20 条记录的省份归属亦已修正。2007 年化学河北赛区 32 条证书年份存疑，2008 年 NOIP 科协版有 1,171 个唯一证书号，与 CCF 公布的总人数相差 6 人。[2007–2008 年度公示](https://xiaoxiaotong.org/News/noticleView.aspx?AID=2744)、[2008–2009 年度公示](https://www.xiaoxiaotong.org/News/ArticleView.aspx?AID=4118)、[CCF NOIP 2008 总结](https://www.ccf.org.cn/wqxwcx/ccflwz/2008-12-24/649892.shtml)

**CSP-J/S 覆盖口径**只检查第二轮认证评级名单。第一轮成绩、晋级名单及相关通知无需补采，已有首轮公告保留作来源记录。

- 数学决赛已收录 2013–2026 年的名单，其中 2019 年已通过 15 张完整获奖名单图核对并补录 24 名港澳及海外代表队选手，合计 403 条。2018 年高中数学联赛一等奖覆盖 31 个省级赛区，2021 年起也有联赛名单。2012 年浙江赛区已收录冬令营入围名单，并从转载 PDF 补录全国一、二等奖与浙江省一、二等奖共 1,244 条。
- NOI 全国赛 2002–2026 年均已有正式选手获奖名单，其中 2011 年从 CCF 网页存档恢复 221 条。CSP-J/S 第二轮评级覆盖 2019–2026 年。NOIP 2010 年提高组一等奖已补齐福建、广西和甘肃，共收录全部 28 个赛区 943 条；NOIP 2011 年提高组一等奖已从 CCF 官方附件恢复全部 28 个赛区 945 条。2012–2017 年已收录部分奖级，2018 年从 CCF 六份附件的 Wayback 快照恢复全国名单 16,707 条，证书序号连续，也保留浙江和江苏独立公示。2020–2025 年已有全国公告，2019 年竞赛暂停。[NOI 2011 原表快照](https://web.archive.org/web/20121015153825id_/http://download.noi.cn/2012/CCF%20NOI2011.html)、[NOIP 2018 官方公告](https://www.noi.cn/hjmd/mdgs/2018/2018-12-04/710386.shtml)、[中国计算机学会暂停公告](https://www.noi.cn/xw/2019-08-16/715365.shtml)
- 2012 年物理决赛补录文字转载的 279 条记录，其中安徽 7 人的姓名和奖级已与省级公告核对，全国原始公告仍待查找。2012 年生物学决赛补录 38 条金牌、2 条银牌和 3 条铜牌，银铜牌仍有缺口，主办方原有的前三名报道独立保留。2012 年生物学联赛已收录浙江、云南赛区，2013 年已收录浙江赛区，2014 年已收录江苏、浙江赛区。2016 年和 2018 年各收录 29 份分省表，2018 年另一个汇总附件返回 404。
- CTSC 2012 已从中国计算机学会公告正文补录 83 条获奖记录，其中 1 条年级空缺。CTSC 2013 同一公告下有 49 条获奖记录和从原附件快照恢复的 29 条未获奖成绩。[CTSC 2013 官方公告](https://www.noi.cn/hjmd/mdgs/2013/2013-04-12/710349.shtml)
- 2016 年化学初赛收录了 29 个赛区的一等奖公示原件转载，以及上海、湖南另行发布的名单。2017 年初赛含 30 个省级赛区的附件，贵州链接实际指向第 29 届名单。

国际赛个人成绩已向前补至 IPhO 1986 年、IChO 1987 年和 IBO 1993 年，分别新增 123、96 和 75 条 2012 年以前的中国队记录。早期 IBO 的 1994、1995、1996、1999、2009 年官方 PDF 均已下载并逐页识读复核，补齐官方总分、名次及选手编号。原定 2020 年的 IPhO 延期，2020 年的 IdPhO 以独立赛事收录。2022 年 IBO 官方成绩册未列中国代表队。[IPhO 中国队成绩档案](https://ipho-unofficial.org/countries/CHN/individual)、[IChO 中国队成绩档案](https://www.icho-official.org/results/country_info.php?country=China%2C%20People%27s%20Republic%20of)、[IBO 官方成绩册](https://www.ibo-info.org/en/info/results-reports.html)

欧洲女子数学奥林匹克（EGMO）已收录中国队 2023–2026 年的 16 条个人成绩。亚洲物理奥林匹克（APhO）已收录 2014、2016–2019、2022–2026 年的 80 条中国队记录。门捷列夫国际化学奥林匹克（IMChO）已收录 2025–2026 年中国队 11 条记录。[EGMO 中国队档案](https://www.egmo.org/countries/country84/)、[APhO 2026 主办方成绩](https://apho2026.kr/en/APhO_2026_ranking.pdf)、[IMChO 2026 南开大学报道](https://news.nankai.edu.cn/ywsd/system/2026/04/27/030071652.shtml)

## 查询 SQLite

运行 `sqlite3 -readonly olympiads.sqlite3` 打开数据库。主要表如下。

| 表 | 内容 |
| --- | --- |
| `notices` | 官方公告及赛事、阶段、发布日期和入库状态，包含待解析公告 |
| `source_files` | 实际获取的网页、文件、API 响应及压缩包成员，含原件链接、处理方式、备注和已有的校验值 |
| `records` | 公告里的逐条结果，以 `source_file_id` 关联来源文件 |
| `notice_sources` | 公告与来源文件的对应关系，保留来源索引、附件标签、提取行数、转载链接及该公告的来源备注 |
| `record_provenance` | 逐条结果的查询视图，一次查询即可取得赛事、公告、实际来源、转载链接和处理方式 |
| `source_file_mirrors` | 原件与供复核或备用的另一版本之间的关联 |
| `notice_issues`、`catalog_errors` | 尚待处理的附件及采集问题 |

`notice_issues.category` 可筛选访问失败（`access`）、待 OCR（`ocr`）、待调整文字或表格解析（`parse`）、文件格式问题（`format`）、来源不符（`source`）和待核对（`review`）。`cache_miss` 表示离线时本地无副本，`out_of_scope` 标出无需补采的 CSP-J/S 第一轮公告。每项保留链接和具体原因。

`notice_sources.provenance` 和 `record_provenance.provenance` 可直接筛选来源。 [来源标记配置](sources/notice_provenance.json)按公告链接和实际来源链接保存，重建数据库时自动回填。转载链接用 `reprint_url` 查询，针对某份公告的处理说明见 `source_note`。

| 来源标记 | 含义 |
| --- | --- |
| `primary` | 已核实为直接发布来源 |
| `archived_primary` | 从网页存档恢复的直接发布来源，保留快照链接与原地址 |
| `reprint` | 从转载文件、图片或网页取得名单 |
| `reprint_verified` | 转载用于确认名单成员，个人字段用直接发布来源核对 |
| `secondary_archive` | 来自第三方赛事档案 |
| `unclassified` | 现有资料尚未标记来源类别 |

按公告统计使用转载的记录数。

```sql
SELECT n.year, n.title, s.provenance, SUM(s.row_count) AS result_count
FROM notice_sources AS s
JOIN notices AS n ON n.id = s.notice_id
WHERE s.provenance IN ('reprint', 'reprint_verified')
GROUP BY n.id, s.provenance
ORDER BY n.year, n.title;
```

同一网址下的不同压缩包成员分别登记，`url` 是压缩包地址，`archive_member` 是成员路径。`records.row_number` 从 1 开始，是结果在该公告 JSON 中的位置。公示、正式发布和更正各自保留。

`records.participant_code` 保存公告公开的准考证号或名单编号。公告只提供编号时，姓名留空。每条结果至少有姓名或编号，并关联到来源名单。

例如，查询浙江物理扫描件的获奖记录及来源。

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

`source_files.method_basis` 中，`recorded` 表示采集时明确记录或从处理记录确认，`inferred` 表示按历史来源的文件类型和采集流程回填，`unknown` 表示提取方式缺少记录。[处理备注](sources/file_processing.json)保存扫描件、复核图和其他已确认来源的具体步骤。

采集脚本会在更新覆盖清单和结果后重建 SQLite。手工补录或更新处理备注后，可以从已有数据重建，无需重新下载。

```sh
python3 scripts/build_database.py
```

SQLite 文件由本地生成，`data/` 和 `sources/` 是重建输入。

## 采集数据格式

| JSON 字段 | 含义 |
| --- | --- |
| `event` | 学科、赛事系列、年份、届次、阶段、发布机构、公告链接、发布日期和公示状态 |
| `sources` | 实际使用的网页、附件或压缩包成员，以及各自提取的记录数 |
| `records` | 姓名、地区、学校、年级、原始结果、统一奖项等级、成绩、名次和来源索引 |
| `issues` | 当前公告中无法下载或自动解析的附件和原因 |

`source_index` 从 0 开始，对应 `sources` 的位置。缺失字段记为 `null`。`result` 保留公告原文，`award_level` 将金银铜和一二三等奖映射为 1、2、3。部分地方公告同时刊出省奖，原文另存于 `province_award`。`score` 与 `rank` 只取公告明确提供的总分和名次。输出仅保留赛事结果所需字段。

公示、正式发布和更正分别保留，状态记录在 `publication_status`。同一选手可能出现在多个公告里，跨文件统计时应按所需阶段和公告版本选取。记录数按公告行数统计。

部分化学历史名单将奖项体现在证书前缀中，采集时按官方名单中可核对的前缀与奖项对应关系恢复奖级。

## 运行采集

需要 Python 3.10+、Poppler 的 `pdftotext`，以及用于 RAR 附件的 `bsdtar`。macOS 自带 `bsdtar`，可用 `brew install poppler` 安装 Poppler。Debian 和 Ubuntu 上可安装 `poppler-utils` 与 `libarchive-tools`。

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python scripts/collect.py
```

重复使用 `--year` 或 `--subject` 可缩小范围。以下示例重建 2025 年的数学和物理数据。

```sh
.venv/bin/python scripts/collect.py --year 2025 --subject math --subject physics
```

脚本从已配置的目录分页发现公告，解析网页表格、Excel、CSV、可提取文字的 PDF 和 ZIP／RAR 附件。`--incremental` 保留已完整收录的数据，采集新公告并复跑待解析及部分收录的公告。`--discover-only` 仅更新覆盖清单。`--reuse-cache` 补抓本地缓存中缺失的资料，`--offline` 使用 `.olympiad-cache/` 复跑。`--output` 可指定独立输出目录。

PDF 先用 Poppler 提取文字，必要时用 pdfplumber 检查文字层和表格。图片名单及确认只有图像的 PDF 标记待 OCR。PDF 有文字但无法解析出名单行时，登记为待调整文字解析。访问受限和附件返回异常分别记录。

## 扫描件 OCR

[OCR 脚本](scripts/ocr_pdf.py)使用 PP-OCRv6 small 和 ONNX Runtime 在本机 CPU 上识别扫描 PDF。需要 Poppler 的 `pdftoppm` 和 `pdfinfo`，以及独立的 OCR 依赖。

```sh
.venv/bin/python -m pip install -r requirements-ocr.txt
.venv/bin/python scripts/ocr_pdf.py --preset cpho-2026-zhejiang \
  --output .olympiad-cache/ocr/cpho-2026-zhejiang-review.json
.venv/bin/python scripts/ocr_pdf.py --preset cnbo-2021 \
  --output .olympiad-cache/ocr/cnbo-2021-review.json
.venv/bin/python scripts/ocr_pdf.py --preset cnbo-2021-notice \
  --compare-to .olympiad-cache/ocr/cnbo-2021-review.json \
  --output .olympiad-cache/ocr/cnbo-2021-notice-review.json
```

[扫描版面配置](sources/ocr_layouts.json)记录原始附件、表格列线、字段映射和预期人数。预设默认运行所有名单页，并从采集缓存读取原附件。也可把本地 PDF 路径传给脚本。调试时可重复使用 `--page` 指定页码，例如给浙江物理预设加上 `--page 3 --page 9`，就能复跑两个奖级切换页。

预设按页纠正倾斜，从表格线划分单元格，保留跨多行印刷的校名。浙江物理按左栏、右栏顺序读取，从公告中已经核对的序号区间确定奖级，并用编号末三位交叉检查。生物学直接识别奖项单元格，两个发布入口可按序号逐字段比较。

核对时先看 `reference_sha256_match` 和 `summary` 中的缺号、重号、奖级人数与异常页，再按行内的 `warnings` 查低置信度字段和两版差异。位置由 `page`、`panel` 和单元格 `bbox` 指定。坐标以旋转、纠斜后页面的左上角为原点，横纵均取 `0` 到 `1`。高置信度也可能有错，核对完成后再将结果补入 `data/`。

调试新扫描件时，可以用 `.venv/bin/python scripts/ocr_pdf.py scan.pdf --page 1 --output .olympiad-cache/ocr/review.json`。通用模式默认识别第 1 页，`--all-pages` 识别整份附件。可用 `--rotate 90` 逆时针旋转，`--crop LEFT TOP RIGHT BOTTOM` 裁出表格，再按从左到右的顺序重复使用 `--column NAME LEFT RIGHT`。列边界以裁剪后的图片为准。通用模式默认输出文字框与置信度。
