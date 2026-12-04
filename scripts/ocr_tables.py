"""Read ruled tables by cell and audit the resulting scan review rows."""

import math
import re
from collections import Counter
from itertools import pairwise

import cv2
import numpy as np

AWARDS = {"一等奖", "二等奖", "三等奖"}


def ink_mask(image):
    # The red channel keeps black type legible under the red seals on these scans.
    return cv2.adaptiveThreshold(image[:, :, 2], 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
                                 cv2.THRESH_BINARY_INV, 31, 11)


def deskew(image):
    height, width = image.shape[:2]
    segments = cv2.HoughLinesP(ink_mask(image), 1, np.pi / 1800, 60,
                              minLineLength=int(width * .12), maxLineGap=int(width * .012))
    if segments is None:
        return image, 0.0
    angles = []
    for x1, y1, x2, y2 in segments.reshape(-1, 4):
        length = int(x2 - x1)
        if length >= width * .12:
            angle = math.degrees(math.atan2(int(y2 - y1), length))
            if abs(angle) < 3:
                angles.append((angle, length))
    remaining = sum(length for _, length in angles) / 2
    for angle, length in sorted(angles):
        remaining -= length
        if remaining <= 0:
            if abs(angle) < .04:
                break
            matrix = cv2.getRotationMatrix2D((width / 2, height / 2), angle, 1)
            return cv2.warpAffine(image, matrix, (width, height), borderValue=(255, 255, 255)), angle
    return image, 0.0


def line_positions(strength, threshold, max_gap):
    hits = np.flatnonzero(strength >= threshold)
    if not hits.size:
        return []
    groups = np.split(hits, np.flatnonzero(np.diff(hits) > max_gap) + 1)
    return [round(np.average(group, weights=strength[group])) for group in groups]


def grid_masks(image):
    height, width = image.shape[:2]
    ink = ink_mask(image)
    vertical = cv2.morphologyEx(cv2.dilate(ink, np.ones((1, 3), np.uint8)), cv2.MORPH_OPEN,
                                np.ones((max(10, int(height * .06)), 1), np.uint8))
    horizontal = cv2.morphologyEx(
        cv2.dilate(ink, np.ones((max(3, round(height * .004) | 1), 1), np.uint8)),
        cv2.MORPH_OPEN, np.ones((1, max(12, int(width * .022))), np.uint8),
    )
    return np.count_nonzero(vertical, axis=0), horizontal


def grid_lines(vertical, horizontal, panel):
    height, width = horizontal.shape
    edges = []
    for expected, radius in panel["guides"]:
        left, right = round((expected - radius) * width), round((expected + radius) * width)
        window = vertical[left:right]
        strength = window.max(initial=0)
        if strength < height * .07:
            raise ValueError(f"no vertical line near x={expected}")
        peaks = line_positions(window, strength * .75, max(3, round(width * .002)))
        edges.append(left + max(peaks, key=lambda x: (window[x], -abs((left + x) / width - expected))))
    if any(right - left < width * .02 for left, right in pairwise(edges)):
        raise ValueError("vertical lines are out of order or too close together")

    left, right = edges[0] + 4, edges[-1] - 4
    support = np.count_nonzero(horizontal[:, left:right], axis=1)
    lines = line_positions(support, (right - left) * .27, max(3, round(height * .005)))
    top, bottom = panel.get("rows_y", (.04, .95))
    lines = [line for line in lines if top * height < line < bottom * height]
    if len(lines) < 2:
        raise ValueError("no ruled rows found")
    return edges, lines


def cell_images(image, bounds, row_height):
    left, top, right, bottom = bounds
    margin = max(2, round(row_height * .105))
    crop = image[top + margin:bottom - margin, left + margin:right - margin, 2]
    if not crop.size:
        return []
    crop = cv2.cvtColor(crop, cv2.COLOR_GRAY2BGR)
    if bottom - top < 1.55 * row_height:
        return [crop]

    # A tall row can contain a wrapped school name. Keep its lines in reading order.
    support = np.count_nonzero(ink_mask(crop), axis=1)
    hits = np.flatnonzero(support >= max(3, int((right - left) * .02)))
    lines = np.split(hits, np.flatnonzero(np.diff(hits) > max(3, round(row_height * .16))) + 1)
    crops = [crop[max(0, line[0] - margin):line[-1] + margin + 1]
             for line in lines if len(line) >= .16 * row_height]
    return crops or [crop]


def normalized_box(bounds, width, height):
    left, top, right, bottom = bounds
    return [round(left / width, 6), round(top / height, 6),
            round(right / width, 6), round(bottom / height, 6)]


def panel_cells(engine, image, edges, lines, fields):
    height, width = image.shape[:2]
    row_height = float(np.median(np.diff(lines)))
    inputs, rows, cells = [], [], []
    for top, bottom in pairwise(lines):
        row = {}
        for field, index in fields.items():
            bounds = (edges[index], top, edges[index + 1], bottom)
            cell = {"bbox": normalized_box(bounds, width, height)}
            row[field] = cell
            start = len(inputs)
            inputs.extend(cell_images(image, bounds, row_height))
            cells.append((cell, start, len(inputs)))
        rows.append(row)
    if not inputs:
        raise ValueError("ruled rows have no readable cell area")
    recognized = engine.recognize_txt(inputs)
    for cell, start, stop in cells:
        cell["text"] = "".join(recognized.txts[start:stop]).strip()
        scores = recognized.scores[start:stop]
        cell["confidence"] = round(float(min(scores, default=0)), 4)
    return rows


def scan_page(engine, image, layout, award_ranges, page):
    image, angle = deskew(image)
    vertical, horizontal = grid_masks(image)
    result = {"page": page, "deskew_degrees": round(float(angle), 5), "panels": [], "issues": []}
    for number, panel in enumerate(layout["panels"], 1):
        try:
            edges, lines = grid_lines(vertical, horizontal, panel)
            cells = panel_cells(engine, image, edges, lines, layout["fields"])
        except ValueError as error:
            result["issues"].append({"panel": number, "message": str(error)})
            continue
        rows = []
        for band, row in enumerate(cells, 1):
            serial_text = row["serial"]["text"]
            serial = int(serial_text) if re.fullmatch(r"[0-9]{1,5}", serial_text) else None
            if serial is None and (serial_text in {"序号", "姓名"} or row["name"]["text"] == "姓名"
                                   or re.match(r"^[一二三]等奖[（(]", row["school"]["text"])
                                   or not any(cell["text"] for cell in row.values())):
                continue
            warnings = []
            if serial is None:
                warnings.append("unreadable_serial")
            reference = row.pop("number_check", None)
            if reference is not None:
                award, first = next(((label, lo) for label, lo, hi in award_ranges
                                     if serial is not None and lo <= serial <= hi), (None, None))
                number_tail = re.search(r"([0-9]{3})$", reference["text"])
                if not number_tail:
                    warnings.append("unreadable_number_check")
                elif first is not None and int(number_tail[1]) != serial - first + 1:
                    warnings.append("number_check_mismatch")
            else:
                award = row["award"]["text"]
            if award not in AWARDS:
                award = None
                warnings.append("unreadable_award")
            for field, cell in row.items():
                if not cell["text"]:
                    warnings.append(f"missing:{field}")
                elif cell["confidence"] < (.95 if field == "name" else .90):
                    warnings.append(f"low_confidence:{field}")
            rows.append({"band": band, "serial": serial, "award": award, "cells": row, "warnings": warnings})
        if not rows:
            result["issues"].append({"panel": number, "message": "no participant rows recognized"})
        result["panels"].append({"panel": number, "band_count": len(cells), "rows": rows})
    return result


def review_rows(review):
    return [row for page in review["pages"] for panel in page["panels"] for row in panel["rows"]]


def compare_reviews(review, reference):
    if reference.get("roster") != review["roster"]:
        raise ValueError("the reference review must describe the same roster")
    previous = review_rows(reference)
    current = review_rows(review)
    reference_counts = Counter(row["serial"] for row in previous)
    current_counts = Counter(row["serial"] for row in current)
    unique_reference = {r["serial"]: r for r in previous if r["serial"] and reference_counts[r["serial"]] == 1}
    common = {serial for serial, count in current_counts.items() if count == 1 and serial in unique_reference}
    changes = Counter()
    for row in current:
        if row["serial"] not in common:
            continue
        other = unique_reference[row["serial"]]
        comparable = (row["cells"].keys() & other["cells"].keys()) - {"serial"}
        for field in sorted(comparable):
            if row["cells"][field]["text"] != other["cells"][field]["text"]:
                row["warnings"].append(f"different_in_reference:{field}")
                changes[field] += 1
    return {
        "reference_preset": reference.get("preset"), "reference_sha256": reference.get("sha256"),
        "matched_serials": len(common), "differences_by_field": dict(sorted(changes.items())),
        "only_in_current": sorted((current_counts.keys() - reference_counts.keys()) - {None}),
        "only_in_reference": sorted((reference_counts.keys() - current_counts.keys()) - {None}),
    }


def summarize_review(review, expected, full_review, award_ranges):
    rows = review_rows(review)
    serials = Counter(row["serial"] for row in rows if row["serial"] is not None)
    awards = Counter(row["award"] for row in rows if row["award"])
    expected_awards = {label: hi - lo + 1 for label, lo, hi in award_ranges}
    duplicates = {serial for serial, count in serials.items() if count > 1}
    for i, row in enumerate(rows, 1):
        if row["serial"] in duplicates:
            row["warnings"].append("duplicate_serial")
        if row["serial"] is not None and not 1 <= row["serial"] <= expected:
            row["warnings"].append("serial_out_of_range")
        if full_review and len(rows) == expected and row["serial"] != i:
            row["warnings"].append("serial_order_mismatch")
    return {
        "full_review": full_review, "row_count": len(rows), "expected_document_rows": expected,
        "missing_serials": sorted(set(range(1, expected + 1)) - serials.keys()) if full_review else None,
        "duplicate_serials": sorted(duplicates),
        "award_counts": dict(sorted(awards.items())),
        "expected_award_counts": expected_awards or None,
        "award_counts_match": awards == expected_awards if full_review and expected_awards else None,
        "rows_with_warnings": sum(bool(row["warnings"]) for row in rows),
        "warnings_by_type": dict(sorted(Counter(w for row in rows for w in row["warnings"]).items())),
        "pages_with_issues": [page["page"] for page in review["pages"] if page["issues"]],
    }
