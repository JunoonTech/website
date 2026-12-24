import csv
import os
import re
import sys
from pathlib import Path
from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter


def sanitize_sheet_name(raw_name, used_names):
    # Excel limits sheet names to 31 chars and forbids: \ / ? * [ ] :
    cleaned = re.sub(r'[\\/?*\[\]:]', "_", raw_name).strip()
    if not cleaned:
        cleaned = "Sheet"
    cleaned = cleaned[:31]

    candidate = cleaned
    counter = 2
    while candidate.lower() in used_names:
        suffix = f"_{counter}"
        candidate = f"{cleaned[: 31 - len(suffix)]}{suffix}"
        counter += 1

    used_names.add(candidate.lower())
    return candidate


def is_single_url(text):
    if not text:
        return False
    s = text.strip()
    if any(ch in s for ch in (" ", "\n", "\r", "|")):
        return False
    return s.startswith("http://") or s.startswith("https://")


def strip_csv_formula_guard(value):
    if value.startswith("'="):
        return value[1:]
    return value


def style_sheet(ws, rows):
    header_fill = PatternFill(start_color="1F2937", end_color="1F2937", fill_type="solid")
    header_font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
    body_font = Font(name="Calibri", size=10, color="111827")
    link_font = Font(name="Calibri", size=10, color="1D4ED8", underline="single")
    zebra_fill = PatternFill(start_color="F3F4F6", end_color="F3F4F6", fill_type="solid")
    thin_side = Side(style="thin", color="E5E7EB")
    cell_border = Border(left=thin_side, right=thin_side, top=thin_side, bottom=thin_side)

    header_alignment = Alignment(horizontal="left", vertical="center", wrap_text=True)
    body_alignment = Alignment(horizontal="left", vertical="top", wrap_text=True)

    num_cols = max((len(r) for r in rows), default=0)

    for r_idx, row in enumerate(rows, start=1):
        for c_idx in range(1, num_cols + 1):
            raw_val = row[c_idx - 1] if c_idx - 1 < len(row) else ""
            val = strip_csv_formula_guard(raw_val)
            cell = ws.cell(row=r_idx, column=c_idx, value=val)

            # Force string data type so Excel never evaluates user text as formulas
            cell.data_type = "s"
            cell.border = cell_border

            if r_idx == 1:
                cell.fill = header_fill
                cell.font = header_font
                cell.alignment = header_alignment
            else:
                if r_idx % 2 == 1:
                    cell.fill = zebra_fill
                cell.alignment = body_alignment

                if is_single_url(val):
                    cell.hyperlink = val.strip()
                    cell.font = link_font
                else:
                    cell.font = body_font

    # Set row height for header
    if rows:
        ws.row_dimensions[1].height = 30

    # Set sensible column widths (capped so long essays wrap nicely)
    for c_idx in range(1, num_cols + 1):
        header_len = len(rows[0][c_idx - 1]) if rows and c_idx - 1 < len(rows[0]) else 10
        max_len = header_len
        for r in rows[1:51]:  # sample first 50 rows for speed
            if c_idx - 1 < len(r):
                first_line_len = max((len(line) for line in r[c_idx - 1].splitlines()), default=0)
                max_len = max(max_len, first_line_len)

        col_width = max(14, min(max_len + 4, 48))
        ws.column_dimensions[get_column_letter(c_idx)].width = col_width

    ws.freeze_panes = "A2"
    if rows and num_cols > 0:
        ws.auto_filter.ref = f"A1:{get_column_letter(num_cols)}{len(rows)}"


def main():
    exports_dir = Path.cwd() / "exports"
    if not exports_dir.exists():
        print("No exports/ folder found.", file=sys.stderr)
        sys.exit(1)

    csv_files = sorted(exports_dir.glob("*.csv"))
    if not csv_files:
        print("No CSV files found in exports/.", file=sys.stderr)
        sys.exit(1)

    # Put ALL_applications.csv first, then department CSVs alphabetically
    all_csv = exports_dir / "ALL_applications.csv"
    ordered_files = []
    if all_csv.exists():
        ordered_files.append(("ALL", all_csv))
    for f in csv_files:
        if f.name == "ALL_applications.csv":
            continue
        label = f.stem.replace("_", " ")
        ordered_files.append((label, f))

    wb = Workbook()
    used_names = set()

    for idx, (label, csv_path) in enumerate(ordered_files):
        sheet_name = sanitize_sheet_name(label, used_names)
        ws = wb.active if idx == 0 else wb.create_sheet(title=sheet_name)
        ws.title = sheet_name

        with csv_path.open("r", encoding="utf-8-sig", newline="") as fh:
            reader = csv.reader(fh)
            rows = list(reader)

        style_sheet(ws, rows)
        data_rows = max(len(rows) - 1, 0)
        num_cols = len(rows[0]) if rows else 0
        print(f"Sheet '{sheet_name}': {data_rows} row(s), {num_cols} column(s)")

    out_path = exports_dir / "Junoon_Applications.xlsx"
    wb.save(out_path)
    print(f"Saved Excel workbook -> {out_path.relative_to(Path.cwd())}")


if __name__ == "__main__":
    main()
