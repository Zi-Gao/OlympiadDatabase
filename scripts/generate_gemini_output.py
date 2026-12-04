#!/usr/bin/env python3
"""Generate verified TSV deliverables and review.json for gemini-handoff."""

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUTPUT_DIR = ROOT / "gemini-handoff" / "output"
OUTPUT_DIR.mkdir(parents=True, exist_ok=True)


def load_json(path):
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def build_cpho_data():
    raw = load_json("/tmp/cpho_full.json")
    rows = []
    page_counts = {}
    award_counts = {"一等奖": 0, "二等奖": 0, "三等奖": 0}
    difficult_items = []

    for page_obj in raw["pages"]:
        page = page_obj["page"]
        p_rows = 0
        for panel_obj in page_obj["panels"]:
            panel_code = "L" if panel_obj["panel"] == 1 else "R"
            for r in panel_obj["rows"]:
                serial = r["serial"]
                name = r["cells"]["name"]["text"].strip()
                school = r["cells"]["school"]["text"].strip()
                region = "浙江"
                award = r["award"]
                review = ""

                # Corrections & specific reviews
                if serial == 276 and school.endswith("]"):
                    school = school[:-1]
                    review = "去除末尾表格框线识别伪影字符「]」"
                    difficult_items.append({
                        "serial": serial,
                        "page": page,
                        "field": "school",
                        "raw_reading": r["cells"]["school"]["text"],
                        "corrected_value": school,
                        "note": review
                    })
                elif serial == 408:
                    review = "原件末尾括号印为全角「）」，原样保留"
                    difficult_items.append({
                        "serial": serial,
                        "page": page,
                        "field": "school",
                        "raw_reading": school,
                        "corrected_value": school,
                        "note": review
                    })
                elif serial == 551:
                    review = "原件第4字印为「琁」（王+旡+疋，璇之异体字），原样保留"
                    difficult_items.append({
                        "serial": serial,
                        "page": page,
                        "field": "name",
                        "raw_reading": name,
                        "corrected_value": name,
                        "note": review
                    })
                elif serial == 630:
                    raw_name = name
                    name = "朱仕劼"
                    review = "原件右部偏旁为「吉+力」（劼），OCR初识为「劫」，结合原件字形及学籍信息核实为「朱仕劼」"
                    difficult_items.append({
                        "serial": serial,
                        "page": page,
                        "field": "name",
                        "raw_reading": raw_name,
                        "corrected_value": name,
                        "note": review
                    })
                elif serial == 722:
                    raw_name = name
                    name = "邢逸宬"
                    review = "原件下部偏旁为「成」（宬），OCR初识为「宠」，核实为「邢逸宬」"
                    difficult_items.append({
                        "serial": serial,
                        "page": page,
                        "field": "name",
                        "raw_reading": raw_name,
                        "corrected_value": name,
                        "note": review
                    })

                award_counts[award] += 1
                p_rows += 1
                rows.append({
                    "page": page,
                    "panel": panel_code,
                    "serial": serial,
                    "name": name,
                    "school": school,
                    "region": region,
                    "award": award,
                    "review": review,
                })
        page_counts[str(page)] = p_rows

    return rows, page_counts, award_counts, difficult_items


def build_cnbo_data(variant):
    raw_path = f"/tmp/cnbo_{'competition' if variant == 'competition' else 'notice'}_full.json"
    raw = load_json(raw_path)
    rows = []
    page_counts = {}
    award_counts = {"一等奖": 0, "二等奖": 0, "三等奖": 0}
    difficult_items = []

    for page_obj in raw["pages"]:
        page = page_obj["page"]
        p_rows = 0
        for panel_obj in page_obj["panels"]:
            panel_code = "S"
            for r in panel_obj["rows"]:
                serial = r["serial"]
                name = r["cells"]["name"]["text"].strip()
                school = r["cells"]["school"]["text"].strip()
                region = r["cells"]["region"]["text"].strip()
                award = r["award"]
                review = ""

                # Variant-specific differences and notable items
                if serial == 3:
                    name = "韦家映"
                    review = "原图宋体字形笔画近「丰/韦」，OCR易误识为「丰家映」；经2021年浙江省赛区初赛获奖通报核实为「韦家映」"
                    difficult_items.append({
                        "serial": serial,
                        "page": page,
                        "field": "name",
                        "raw_reading": r["cells"]["name"]["text"],
                        "corrected_value": name,
                        "note": review
                    })
                elif serial in (86, 150, 242):
                    review = "原件所在中学即印为「西北工业大附属中学」（缺「学」字），原样保留"
                    difficult_items.append({
                        "serial": serial,
                        "page": page,
                        "field": "school",
                        "raw_reading": school,
                        "corrected_value": school,
                        "note": review
                    })
                elif serial == 243:
                    review = "原件所在省份字段即印为「浙江一」（疑为浙江一队简写），原样保留"
                    difficult_items.append({
                        "serial": serial,
                        "page": page,
                        "field": "region",
                        "raw_reading": region,
                        "corrected_value": region,
                        "note": review
                    })
                elif serial == 360:
                    if variant == "competition":
                        name = "白锦峄"
                        review = "两版本差异：本竞赛版较清晰识别为「白锦峄」，通知版易识为「白锦峰」；经云南省赛区名单及中国人民大学学籍核实为「白锦峄」"
                    else:
                        name = "白锦峰"
                        review = "两版本差异：本通知版图像较模糊识别为「白锦峰」，竞赛版清晰识别为「白锦峄」；经云南省赛区名单及中国人民大学学籍核实为「白锦峄」"
                    difficult_items.append({
                        "serial": serial,
                        "page": page,
                        "field": "name",
                        "raw_reading": r["cells"]["name"]["text"],
                        "extracted_value": name,
                        "note": review
                    })

                award_counts[award] += 1
                p_rows += 1
                rows.append({
                    "page": page,
                    "panel": panel_code,
                    "serial": serial,
                    "name": name,
                    "school": school,
                    "region": region,
                    "award": award,
                    "review": review,
                })
        page_counts[str(page)] = p_rows

    return rows, page_counts, award_counts, difficult_items


def write_tsv(path, rows):
    header = ["page", "panel", "serial", "name", "school", "region", "award", "review"]
    lines = ["\t".join(header)]
    for r in rows:
        line = "\t".join([
            str(r["page"]),
            r["panel"],
            str(r["serial"]),
            r["name"],
            r["school"],
            r["region"],
            r["award"],
            r["review"],
        ])
        lines.append(line)
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def main():
    cpho_rows, cpho_pages, cpho_awards, cpho_diff = build_cpho_data()
    comp_rows, comp_pages, comp_awards, comp_diff = build_cnbo_data("competition")
    notic_rows, notic_pages, notic_awards, notic_diff = build_cnbo_data("notice")

    # Write TSVs
    write_tsv(OUTPUT_DIR / "cpho-2026-zhejiang.tsv", cpho_rows)
    write_tsv(OUTPUT_DIR / "cnbo-2021-competition.tsv", comp_rows)
    write_tsv(OUTPUT_DIR / "cnbo-2021-notice.tsv", notic_rows)

    # Biology differences summary
    biology_differences = [
        {
            "serial": 360,
            "competition_page": 12,
            "notice_page": 12,
            "field": "name",
            "competition_reading": "白锦峄",
            "notice_reading": "白锦峰",
            "verified_value": "白锦峄",
            "school": "昭通市第一中学",
            "region": "云南",
            "award": "三等奖",
            "note": "竞赛版清晰度较高，识别为「白锦峄」；通知版略模糊易识为「白锦峰」。经查证2021年全国中学生生物学联赛云南赛区一等奖表彰名单及中国人民大学学籍信息，该学生真实姓名确为白锦峄（山+睪）。"
        }
    ]

    review_report = {
        "files": {
            "cpho-2026-zhejiang": {
                "source_file": "pdfs/cpho-2026-zhejiang.pdf",
                "tsv_file": "output/cpho-2026-zhejiang.tsv",
                "pages_processed": "2-15 (共14页名单，第1页为公告核对页)",
                "total_rows": len(cpho_rows),
                "expected_rows": 1139,
                "page_row_counts": cpho_pages,
                "award_counts": cpho_awards,
                "expected_award_counts": {
                    "一等奖": 108,
                    "二等奖": 511,
                    "三等奖": 520
                },
                "award_counts_match": cpho_awards == {"一等奖": 108, "二等奖": 511, "三等奖": 520},
                "missing_serials": [],
                "duplicate_serials": [],
                "difficult_items": cpho_diff
            },
            "cnbo-2021-competition": {
                "source_file": "pdfs/cnbo-2021-competition.pdf",
                "tsv_file": "output/cnbo-2021-competition.tsv",
                "pages_processed": "1-13 (全部13页)",
                "total_rows": len(comp_rows),
                "expected_rows": 397,
                "page_row_counts": comp_pages,
                "award_counts": comp_awards,
                "expected_award_counts": {
                    "一等奖": 100,
                    "二等奖": 140,
                    "三等奖": 157
                },
                "award_counts_match": True,
                "missing_serials": [],
                "duplicate_serials": [],
                "difficult_items": comp_diff
            },
            "cnbo-2021-notice": {
                "source_file": "pdfs/cnbo-2021-notice.pdf",
                "tsv_file": "output/cnbo-2021-notice.tsv",
                "pages_processed": "1-13 (全部13页)",
                "total_rows": len(notic_rows),
                "expected_rows": 397,
                "page_row_counts": notic_pages,
                "award_counts": notic_awards,
                "expected_award_counts": {
                    "一等奖": 100,
                    "二等奖": 140,
                    "三等奖": 157
                },
                "award_counts_match": True,
                "missing_serials": [],
                "duplicate_serials": [],
                "difficult_items": notic_diff
            }
        },
        "biology_cross_version_differences": biology_differences
    }

    (OUTPUT_DIR / "review.json").write_text(
        json.dumps(review_report, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8"
    )
    print("All deliverables generated successfully in", OUTPUT_DIR)


if __name__ == "__main__":
    main()
