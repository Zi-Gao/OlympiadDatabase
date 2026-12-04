"""Run local PP-OCRv6 on scanned PDF tables and write review JSON."""

import argparse
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path
from shutil import which
from statistics import median
from tempfile import TemporaryDirectory

MODEL = "PP-OCRv6 small"
ROOT = Path(__file__).resolve().parents[1]


def page_count(pdf):
    output = subprocess.run(["pdfinfo", str(pdf)], capture_output=True, check=True, timeout=90)
    pages = re.search(rb"^Pages:\s+(\d+)", output.stdout, re.MULTILINE)
    if not pages:
        raise ValueError("pdfinfo did not report a page count")
    return int(pages[1])


def file_hash(path):
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def recognize(engine, image_path, width, height):
    result = engine(str(image_path))
    if result.boxes is None:
        return []

    boxes = []
    for polygon, text, confidence in zip(result.boxes, result.txts, result.scores, strict=True):
        left, top = polygon.min(axis=0)
        right, bottom = polygon.max(axis=0)
        boxes.append({
            "text": text,
            "confidence": float(confidence),
            "left": float(left / width),
            "top": float(top / height),
            "width": float((right - left) / width),
            "height": float((bottom - top) / height),
        })
    return boxes


def table_rows(boxes, columns):
    selected = []
    for box in boxes:
        center_x = box["left"] + box["width"] / 2
        for label, left, right in columns:
            if left <= center_x < right:
                center_y = box["top"] + box["height"] / 2
                selected.append((center_y, label, box))
                break
    if not selected:
        return []
    tolerance = 0.60 * median(box["height"] for _, _, box in selected)
    row_centers, rows = [], []
    for y, label, box in sorted(selected, key=lambda item: item[0]):
        if not row_centers or y - median(row_centers) > tolerance:
            row_centers = []
            rows.append({})
        row_centers.append(y)
        rows[-1].setdefault(label, []).append(box)
    result = []
    for row in rows:
        cells = dict.fromkeys(label for label, _, _ in columns)
        for label, boxes in row.items():
            ordered = sorted(boxes, key=lambda box: box["left"])
            cells[label] = {
                "text": " ".join(box["text"] for box in ordered),
                "confidence": min(box["confidence"] for box in ordered),
            }
        result.append(cells)
    return result


def render(pdf, page, folder, dpi, rotation, crop):
    from PIL import Image

    image_path = folder / "page.png"
    image_path.unlink(missing_ok=True)
    subprocess.run(
        ["pdftoppm", "-f", str(page), "-l", str(page), "-r", str(dpi), "-png", "-singlefile",
         str(pdf), str(image_path.with_suffix(""))],
        check=True, capture_output=True, timeout=90,
    )
    with Image.open(image_path) as source:
        if not rotation and not crop:
            return image_path, source.width, source.height
        image = source.convert("RGB")
    if rotation:
        image = image.rotate(rotation, expand=True)
    if crop:
        left, top, right, bottom = crop
        bounds = (int(left * image.width), int(top * image.height),
                  int(right * image.width), int(bottom * image.height))
        if bounds[0] == bounds[2] or bounds[1] == bounds[3]:
            raise ValueError("crop is smaller than one pixel at the selected DPI")
        image = image.crop(bounds)
    image.save(image_path)
    return image_path, image.width, image.height


def preset_page(engine, image, page, layout, award_ranges):
    import cv2
    from ocr_tables import scan_page

    pixels = cv2.imread(str(image), cv2.IMREAD_COLOR)
    if pixels is None:
        raise ValueError("could not open the rendered page")
    result = scan_page(engine, pixels, layout, award_ranges, page)
    rows = sum(len(panel["rows"]) for panel in result["panels"])
    print(f"Page {page}: {rows} rows, {len(result['issues'])} panel issues", file=sys.stderr, flush=True)
    return result


def main():
    config = json.loads((ROOT / "sources" / "ocr_layouts.json").read_text(encoding="utf-8"))
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pdf", type=Path, nargs="?", help="input PDF; a preset can use the collector cache")
    parser.add_argument("--output", type=Path, required=True, help="JSON file for OCR review")
    parser.add_argument("--preset", choices=config["presets"], help="scan and validate a known roster layout")
    parser.add_argument("--cache", type=Path, default=ROOT / ".olympiad-cache", help="collector source cache")
    parser.add_argument("--compare-to", type=Path, help="compare to a preset review of the same roster")
    page_options = parser.add_mutually_exclusive_group()
    page_options.add_argument("--page", type=int, action="append",
                              help="one-based page number; repeat to review selected pages")
    page_options.add_argument("--all-pages", action="store_true", help="review the whole PDF")
    parser.add_argument("--rotate", type=int, choices=(0, 90, 180, 270),
                        help="counterclockwise rotation before cropping")
    parser.add_argument("--crop", type=float, nargs=4, metavar=("LEFT", "TOP", "RIGHT", "BOTTOM"),
                        help="fractional image coordinates after rotation")
    parser.add_argument("--column", nargs=3, action="append", default=[], metavar=("NAME", "LEFT", "RIGHT"),
                        help="return only this column from the cropped image; repeat in left-to-right order")
    parser.add_argument("--dpi", type=int, default=200)
    args = parser.parse_args()
    preset = config["presets"].get(args.preset)
    layout = config["layouts"][preset["layout"]] if preset else None
    if preset and (args.crop or args.column or args.rotate is not None):
        parser.error("a preset supplies its own crop, columns, and rotation")
    if args.compare_to and not preset:
        parser.error("--compare-to requires a preset")
    input_path = args.pdf
    if input_path is None and preset:
        key = hashlib.sha256(preset["attachment"].encode()).hexdigest()
        input_path = args.cache / key
    if input_path is None:
        parser.error("provide a PDF or select a preset")
    if not input_path.is_file():
        parser.error(f"PDF not found: {input_path}; pass a local PDF if the source is absent from the cache")
    pdf = input_path.resolve()
    if pdf == args.output.resolve():
        parser.error("output must differ from the input PDF")
    if any(page < 1 for page in args.page or []) or not 72 <= args.dpi <= 400:
        parser.error("page numbers must be positive and DPI must be between 72 and 400")
    if args.crop:
        left, top, right, bottom = args.crop
        if not (0 <= left < right <= 1 and 0 <= top < bottom <= 1):
            parser.error("crop must be a nonempty rectangle inside the image")
    try:
        columns = [(name, float(left), float(right)) for name, left, right in args.column]
    except ValueError:
        parser.error("column boundaries must be numbers between 0 and 1")
    if len({name for name, _, _ in columns}) != len(columns) or any(
        not (0 <= left < right <= 1) for _, left, right in columns
    ) or any(a[2] > b[1] for a, b in zip(columns, columns[1:])):
        parser.error("columns must have unique names and non-overlapping boundaries in left-to-right order")
    if not which("pdftoppm"):
        parser.error("pdftoppm is required (install Poppler)")
    document_pages = None
    if args.all_pages or preset:
        try:
            excluded = preset.get("skip_pages", []) if preset else []
            document_pages = [page for page in range(1, page_count(pdf) + 1) if page not in excluded]
        except subprocess.CalledProcessError as error:
            parser.error(f"cannot read PDF metadata: {error.stderr.decode(errors='replace').strip()}")
        except (OSError, ValueError, subprocess.TimeoutExpired) as error:
            parser.error(f"cannot read PDF metadata: {error}")
        if not document_pages:
            parser.error("no pages to review")
    pages = list(dict.fromkeys(args.page or document_pages or [1]))
    if preset:
        pages.sort()
    reference = None
    if args.compare_to:
        try:
            reference = json.loads(args.compare_to.read_text(encoding="utf-8"))
            if reference.get("roster") != preset["roster"]:
                raise ValueError("the reference review must describe the same roster")
        except (OSError, ValueError, AttributeError) as error:
            parser.error(f"cannot read the reference review: {error}")
    try:
        from onnxruntime import disable_telemetry_events
        from rapidocr import ModelType, OCRVersion, RapidOCR
    except ModuleNotFoundError as error:
        parser.error(f"{error}. Install the optional dependencies from requirements-ocr.txt")

    disable_telemetry_events()
    engine = RapidOCR(params={
        "Global.use_cls": False,
        "Global.text_score": 0.1,
        "Global.log_level": "warning",
        "Det.ocr_version": OCRVersion.PPOCRV6,
        "Rec.ocr_version": OCRVersion.PPOCRV6,
        "Det.model_type": ModelType.SMALL,
        "Rec.model_type": ModelType.SMALL,
        "Rec.rec_batch_num": 32,
        "EngineConfig.onnxruntime.intra_op_num_threads": 4,
    })
    rotation = layout["rotation"] if layout else args.rotate or 0
    award_ranges = preset.get("award_ranges", []) if preset else []
    results = []
    with TemporaryDirectory(prefix="olympiad-ocr-") as directory:
        for page in pages:
            try:
                image, width, height = render(pdf, page, Path(directory), args.dpi, rotation, args.crop)
                if preset:
                    results.append(preset_page(engine, image, page, layout, award_ranges))
                    continue
            except subprocess.CalledProcessError as error:
                parser.exit(1, f"Cannot render page {page}: {error.stderr.decode(errors='replace').strip()}\n")
            except (OSError, ValueError, subprocess.TimeoutExpired) as error:
                parser.exit(1, f"Cannot render page {page}: {error}\n")
            boxes = recognize(engine, image, width, height)
            results.append({"page": page, "rows": table_rows(boxes, columns)} if columns
                           else {"page": page, "boxes": boxes})

    args.output.parent.mkdir(parents=True, exist_ok=True)
    payload = {"file": input_path.name, "model": MODEL, "dpi": args.dpi, "rotation": rotation, "pages": results}
    if preset:
        from ocr_tables import compare_reviews, summarize_review

        sha256 = file_hash(pdf)
        payload.update({"preset": args.preset, "roster": preset["roster"], "notice": preset["notice"],
                        "attachment": preset["attachment"], "sha256": sha256,
                        "reference_sha256_match": sha256 == preset["sha256"]})
        if reference is not None:
            try:
                payload["comparison"] = compare_reviews(payload, reference)
            except (KeyError, TypeError, ValueError) as error:
                parser.error(f"invalid reference review: {error}")
        payload["summary"] = summarize_review(payload, preset["expected_rows"], pages == document_pages, award_ranges)
    else:
        payload.update({"crop": args.crop, "columns": columns})
    payload["pages"] = payload.pop("pages")
    with TemporaryDirectory(prefix="ocr-output-", dir=args.output.parent) as directory:
        staged = Path(directory) / args.output.name
        staged.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        staged.replace(args.output)


if __name__ == "__main__":
    main()
