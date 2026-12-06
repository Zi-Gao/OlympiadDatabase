# AGENTS.md · OlympiadDatabase 导航指南

本项目整理中国五大学科竞赛（数学、物理、化学、生物学、信息学）公开获奖与成绩数据，并提供 SQLite 数据库构建脚本与 Web 查询端。

---

## 目录速览

| 路径 | 用途 |
| --- | --- |
| `data/<subject>/<year>/*.json` | 各学科分年份的结构化公告与获奖记录（文本真源） |
| `sources/` | 采集覆盖清单（`coverage.json`）、来源溯源标记（`notice_provenance.json`）、文件处理说明（`file_processing.json`）及补充目录配置 |
| `scripts/` | 数据采集、解析与 SQLite 重建脚本（核心入口：`scripts/build_database.py`） |
| `olympiads.sqlite3` | 由 `data/` 与 `sources/` 构建生成的本地查询库（**勿提交进 git**） |
| `web/` | Web 展示与查询应用 |
| `tests/` | 自动化测试 |
| `docs/` | 专项文档与操作手册 |

---

## 按任务查阅对应文档

- **补齐数据、核验名单、扫描件识读、更新 `sources/*.json`、多 Agent 并行采集**  
  → 必读 **[docs/DATA_CURATION.md](docs/DATA_CURATION.md)**
- **了解 SQLite 表结构、视图（`record_provenance`）、`provenance` 含义与常用查询**  
  → 查阅 **[README.md](README.md)**
- **修改入库/采集脚本（`scripts/`）或测试（`tests/`）**  
  → 改动后运行 `python3 scripts/build_database.py` 及 `tests/` 测试验证。
- **开发 Web 端（`web/`）**  
  → 仅修改 `web/` 相关代码与配置，切勿顺带修改 `data/` 或 `sources/`；查询数据结构以 `olympiads.sqlite3` schema 和 `README.md` 为准。

---

## 通用约定

1. **二进制文件不入库**：不要把 `olympiads.sqlite3` 或临时缓存提交进 git。
2. **数据改动必重建验证**：凡改动 `data/` 或 `sources/`，提交前必须运行 `python3 scripts/build_database.py` 确认零报错且 `catalog_errors = 0`。
3. **共享元数据防冲突**：多 Agent 并行改动 `sources/*.json` 时须使用独立 worktree 并由单点串行合入（详见 `docs/DATA_CURATION.md` 第 5 节）。
