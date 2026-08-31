#!/usr/bin/env python3
from __future__ import annotations

import re
import sys
from pathlib import Path

from docx import Document
from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT
from docx.enum.section import WD_SECTION
from docx.enum.style import WD_STYLE_TYPE
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Inches, Pt, RGBColor


HEADING_RE = re.compile(r"^(#{1,6})\s+(.*)$")
BULLET_RE = re.compile(r"^[-*]\s+(.*)$")
ORDERED_RE = re.compile(r"^\d+\.\s+(.*)$")
HEX_LINE_RE = re.compile(r"^(?:[0-9A-Fa-f]{2}\s*){20,}$")
BODY_FONT = "Arial Unicode MS"
CODE_FONT = "Menlo"


def apply_run_font(run, font_name: str, size: Pt | None = None) -> None:
    run.font.name = font_name
    if size is not None:
        run.font.size = size
    r_fonts = run._element.get_or_add_rPr().get_or_add_rFonts()
    for key in ("w:ascii", "w:hAnsi", "w:eastAsia", "w:cs"):
        r_fonts.set(qn(key), font_name)


def apply_paragraph_font(paragraph, font_name: str = BODY_FONT, size: Pt | None = None) -> None:
    for run in paragraph.runs:
        apply_run_font(run, font_name, size)


def clean_inline(text: str) -> str:
    text = text.replace("**", "").replace("__", "")
    text = text.replace("`", "")
    return text.strip()


def set_cell_text(cell, text: str) -> None:
    cell.text = ""
    paragraph = cell.paragraphs[0]
    paragraph.paragraph_format.space_after = Pt(0)
    paragraph.paragraph_format.line_spacing = 1.1
    run = paragraph.add_run(clean_inline(text))
    apply_run_font(run, BODY_FONT, Pt(9))
    cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER


def set_cell_width(cell, width_dxa: int) -> None:
    tc_pr = cell._tc.get_or_add_tcPr()
    tc_w = tc_pr.first_child_found_in("w:tcW")
    if tc_w is None:
        tc_w = OxmlElement("w:tcW")
        tc_pr.append(tc_w)
    tc_w.set(qn("w:type"), "dxa")
    tc_w.set(qn("w:w"), str(width_dxa))


def set_cell_margins(cell, top: int = 80, start: int = 120,
                     bottom: int = 80, end: int = 120) -> None:
    tc_pr = cell._tc.get_or_add_tcPr()
    tc_mar = tc_pr.first_child_found_in("w:tcMar")
    if tc_mar is None:
        tc_mar = OxmlElement("w:tcMar")
        tc_pr.append(tc_mar)
    for edge, value in (("top", top), ("start", start), ("bottom", bottom), ("end", end)):
        margin = tc_mar.find(qn(f"w:{edge}"))
        if margin is None:
            margin = OxmlElement(f"w:{edge}")
            tc_mar.append(margin)
        margin.set(qn("w:w"), str(value))
        margin.set(qn("w:type"), "dxa")


def shade_cell(cell, fill: str) -> None:
    tc_pr = cell._tc.get_or_add_tcPr()
    shd = tc_pr.find(qn("w:shd"))
    if shd is None:
        shd = OxmlElement("w:shd")
        tc_pr.append(shd)
    shd.set(qn("w:fill"), fill)


def create_numbering_instance(document: Document, style_name: str) -> int:
    style = document.styles[style_name]
    base_num_id = int(style._element.pPr.numPr.numId.val)
    numbering = document.part.numbering_part.element
    base_num = next(
        item for item in numbering.findall(qn("w:num"))
        if int(item.get(qn("w:numId"))) == base_num_id
    )
    abstract_id = base_num.find(qn("w:abstractNumId")).get(qn("w:val"))
    next_num_id = max(
        [int(item.get(qn("w:numId"))) for item in numbering.findall(qn("w:num"))] + [0]
    ) + 1

    num = OxmlElement("w:num")
    num.set(qn("w:numId"), str(next_num_id))
    abstract = OxmlElement("w:abstractNumId")
    abstract.set(qn("w:val"), abstract_id)
    num.append(abstract)
    level_override = OxmlElement("w:lvlOverride")
    level_override.set(qn("w:ilvl"), "0")
    start_override = OxmlElement("w:startOverride")
    start_override.set(qn("w:val"), "1")
    level_override.append(start_override)
    num.append(level_override)
    numbering.append(num)
    return next_num_id


def add_numbered_paragraph(document: Document, text: str, num_id: int) -> None:
    paragraph = document.add_paragraph(clean_inline(text), style="List Number")
    apply_paragraph_font(paragraph, BODY_FONT, Pt(11))
    p_pr = paragraph._p.get_or_add_pPr()
    num_pr = p_pr.get_or_add_numPr()
    ilvl = num_pr.get_or_add_ilvl()
    ilvl.set(qn("w:val"), "0")
    num = num_pr.get_or_add_numId()
    num.set(qn("w:val"), str(num_id))


def set_table_borders(table) -> None:
    tbl = table._tbl
    tbl_pr = tbl.tblPr
    borders = tbl_pr.first_child_found_in("w:tblBorders")
    if borders is None:
      borders = OxmlElement("w:tblBorders")
      tbl_pr.append(borders)
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
      element = borders.find(qn(f"w:{edge}"))
      if element is None:
        element = OxmlElement(f"w:{edge}")
        borders.append(element)
      element.set(qn("w:val"), "single")
      element.set(qn("w:sz"), "4")
      element.set(qn("w:space"), "0")
      element.set(qn("w:color"), "BFBFBF")


def prevent_row_split(row) -> None:
    tr_pr = row._tr.get_or_add_trPr()
    if tr_pr.find(qn("w:cantSplit")) is None:
        tr_pr.append(OxmlElement("w:cantSplit"))


def ensure_styles(document: Document) -> None:
    normal = document.styles["Normal"]
    normal.font.name = BODY_FONT
    normal._element.rPr.rFonts.set(qn("w:ascii"), BODY_FONT)
    normal._element.rPr.rFonts.set(qn("w:hAnsi"), BODY_FONT)
    normal._element.rPr.rFonts.set(qn("w:eastAsia"), BODY_FONT)
    normal.font.size = Pt(11)
    normal.paragraph_format.space_after = Pt(6)
    normal.paragraph_format.line_spacing = 1.25
    normal.paragraph_format.widow_control = True

    heading_tokens = {
        "Title": (24, "1F4D78", 0, 12),
        "Heading 1": (16, "2E74B5", 18, 10),
        "Heading 2": (13, "2E74B5", 14, 7),
        "Heading 3": (12, "1F4D78", 10, 5),
        "Heading 4": (11, "1F4D78", 8, 4),
    }
    for name, (size, color, before, after) in heading_tokens.items():
        style = document.styles[name]
        style.font.name = BODY_FONT
        style._element.rPr.rFonts.set(qn("w:ascii"), BODY_FONT)
        style._element.rPr.rFonts.set(qn("w:hAnsi"), BODY_FONT)
        style._element.rPr.rFonts.set(qn("w:eastAsia"), BODY_FONT)
        style.font.size = Pt(size)
        style.font.color.rgb = RGBColor.from_string(color)
        style.paragraph_format.space_before = Pt(before)
        style.paragraph_format.space_after = Pt(after)
        style.paragraph_format.keep_together = True
        style.paragraph_format.keep_with_next = True

    title_p_pr = document.styles["Title"]._element.get_or_add_pPr()
    title_border = title_p_pr.find(qn("w:pBdr"))
    if title_border is not None:
        title_p_pr.remove(title_border)
    title_r_pr = document.styles["Title"]._element.get_or_add_rPr()
    title_spacing = title_r_pr.find(qn("w:spacing"))
    if title_spacing is not None:
        title_r_pr.remove(title_spacing)

    if "Code Block" not in document.styles:
        style = document.styles.add_style("Code Block", WD_STYLE_TYPE.PARAGRAPH)
        style.font.name = CODE_FONT
        style._element.rPr.rFonts.set(qn("w:eastAsia"), CODE_FONT)
        style.font.size = Pt(9)
        style.paragraph_format.keep_together = True

    for name in ("List Bullet", "List Number"):
        style = document.styles[name]
        style.font.name = BODY_FONT
        style._element.rPr.rFonts.set(qn("w:eastAsia"), BODY_FONT)
        style.paragraph_format.left_indent = Inches(0.375)
        style.paragraph_format.first_line_indent = Inches(-0.188)
        style.paragraph_format.space_after = Pt(4)
        style.paragraph_format.line_spacing = 1.25
        style.paragraph_format.widow_control = True


def add_code_block(document: Document, lines: list[str]) -> None:
    paragraph = document.add_paragraph(style="Code Block")
    run = paragraph.add_run("\n".join(lines))
    apply_run_font(run, CODE_FONT, Pt(9))


def parse_table(lines: list[str], start: int) -> tuple[list[list[str]], int] | tuple[None, int]:
    if start + 1 >= len(lines):
        return None, start
    first = lines[start].strip()
    second = lines[start + 1].strip()
    if "|" not in first or "|" not in second:
        return None, start
    if not re.match(r"^\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$", second):
        return None, start

    rows = []
    index = start
    while index < len(lines):
        line = lines[index].strip()
        if not line.startswith("|"):
            break
        cells = [item.strip() for item in line.strip("|").split("|")]
        rows.append(cells)
        index += 1
    return rows, index


def add_table(document: Document, rows: list[list[str]]) -> None:
    if len(rows) < 2:
        return
    header = rows[0]
    body = rows[2:] if len(rows) > 2 else []
    table = document.add_table(rows=1, cols=len(header))
    table.style = "Table Grid"
    table.autofit = False
    width_patterns = {
        2: [2500, 6860],
        3: [1200, 2500, 5660],
        4: [900, 1500, 900, 6060],
        5: [1200, 1850, 1050, 2630, 2630],
    }
    widths = width_patterns.get(len(header), [9360 // len(header)] * len(header))
    if len(header) == 5 and clean_inline(header[0]) == "请求":
        widths = [700, 700, 1300, 3800, 2860]
    elif len(header) == 5 and clean_inline(header[0]) == "功能":
        widths = [1350, 900, 1100, 2600, 3410]
    elif (len(header) == 5 and clean_inline(header[0]) == "序号"
            and clean_inline(header[2]) == "Message Type"):
        widths = [600, 2200, 1500, 1500, 3560]
    elif len(header) == 5 and clean_inline(header[0]) == "序号":
        widths = [600, 1700, 1800, 3200, 2060]
    elif len(header) == 4 and clean_inline(header[0]) == "Message Type":
        widths = [1200, 1600, 2200, 4360]
    elif len(header) == 4 and clean_inline(header[0]) == "SubCommand":
        widths = [1400, 2100, 2200, 3660]
    elif len(header) == 4 and clean_inline(header[0]) == "顺序" and clean_inline(header[1]) == "字段":
        widths = [650, 2050, 1550, 5110]
    elif len(header) == 3 and clean_inline(header[0]) == "项目":
        widths = [1300, 4300, 3760]
    elif len(header) == 3 and clean_inline(header[0]) == "功能":
        widths = [1350, 1450, 6560]
    elif len(header) == 3 and clean_inline(header[0]) == "Result":
        widths = [1000, 1800, 6560]
    elif len(header) == 3 and clean_inline(header[0]) == "数据类型":
        widths = [1800, 1600, 5960]
    elif (len(header) == 3 and clean_inline(header[0]) in ("字段", "字段名")
          and clean_inline(header[1]) == "类型"):
        widths = [2300, 1300, 5760]
    elif len(header) == 2 and clean_inline(header[0]) == "Result":
        widths = [1200, 8160]
    if len(header) == 3 and clean_inline(header[0]) == "内容":
        widths = [1800, 3780, 3780]
    widths[-1] += 9360 - sum(widths)
    for col, text in enumerate(header):
        set_cell_text(table.rows[0].cells[col], text)
        set_cell_width(table.rows[0].cells[col], widths[col])
        set_cell_margins(table.rows[0].cells[col])
        shade_cell(table.rows[0].cells[col], "E8EEF5")
        for run in table.rows[0].cells[col].paragraphs[0].runs:
            run.bold = True
    prevent_row_split(table.rows[0])
    header_properties = table.rows[0]._tr.get_or_add_trPr()
    repeat_header = OxmlElement("w:tblHeader")
    repeat_header.set(qn("w:val"), "true")
    header_properties.append(repeat_header)
    for row in body:
        cells = table.add_row().cells
        for col in range(len(header)):
            set_cell_text(cells[col], row[col] if col < len(row) else "")
            set_cell_width(cells[col], widths[col])
            set_cell_margins(cells[col])
        prevent_row_split(table.rows[-1])
    tbl_pr = table._tbl.tblPr
    tbl_width = tbl_pr.first_child_found_in("w:tblW")
    tbl_width.set(qn("w:type"), "dxa")
    tbl_width.set(qn("w:w"), "9360")
    tbl_indent = OxmlElement("w:tblInd")
    tbl_indent.set(qn("w:type"), "dxa")
    tbl_indent.set(qn("w:w"), "120")
    tbl_pr.append(tbl_indent)
    layout = OxmlElement("w:tblLayout")
    layout.set(qn("w:type"), "fixed")
    tbl_pr.append(layout)
    grid = table._tbl.tblGrid
    for child in list(grid):
        grid.remove(child)
    for width in widths:
        grid_col = OxmlElement("w:gridCol")
        grid_col.set(qn("w:w"), str(width))
        grid.append(grid_col)
    set_table_borders(table)
    document.add_paragraph("")


def export_markdown(source: Path, output: Path) -> None:
    lines = source.read_text(encoding="utf-8").splitlines()
    document = Document()
    ensure_styles(document)

    section = document.sections[0]
    section.page_width = Inches(8.5)
    section.page_height = Inches(11.0)
    section.top_margin = Inches(1.0)
    section.bottom_margin = Inches(1.0)
    section.left_margin = Inches(1.0)
    section.right_margin = Inches(1.0)
    section.header_distance = Inches(0.492)
    section.footer_distance = Inches(0.492)
    section.start_type = WD_SECTION.NEW_PAGE

    header = section.header.paragraphs[0]
    header.text = "蓝牙车盒 / 通信协议 V1.2"
    header.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    for run in header.runs:
        apply_run_font(run, BODY_FONT, Pt(8.5))
        run.font.color.rgb = RGBColor(110, 120, 132)

    footer = section.footer.paragraphs[0]
    footer.alignment = WD_ALIGN_PARAGRAPH.CENTER
    page_run = footer.add_run("第 ")
    page_field = OxmlElement("w:fldSimple")
    page_field.set(qn("w:instr"), "PAGE")
    page_run._r.addnext(page_field)
    footer.add_run(" 页")
    for run in footer.runs:
        apply_run_font(run, BODY_FONT, Pt(8.5))
        run.font.color.rgb = RGBColor(110, 120, 132)

    index = 0
    in_code = False
    code_lines: list[str] = []

    title_added = False
    in_ordered_list = False
    ordered_num_id = None
    while index < len(lines):
        raw = lines[index]
        line = raw.rstrip()
        stripped = line.strip()

        if stripped.startswith("```"):
            if in_code:
                add_code_block(document, code_lines)
                code_lines = []
                in_code = False
            else:
                in_code = True
            index += 1
            continue

        if in_code:
            code_lines.append(line)
            index += 1
            continue

        if not stripped:
            index += 1
            continue

        if stripped == "[[PAGE_BREAK]]":
            breaker = document.add_paragraph()
            breaker.paragraph_format.page_break_before = True
            breaker.paragraph_format.space_after = Pt(0)
            breaker.paragraph_format.line_spacing = Pt(1)
            apply_run_font(breaker.add_run(" "), BODY_FONT, Pt(1))
            in_ordered_list = False
            index += 1
            continue

        table_rows, next_index = parse_table(lines, index)
        if table_rows:
            add_table(document, table_rows)
            in_ordered_list = False
            index = next_index
            continue

        heading = HEADING_RE.match(stripped)
        if heading:
            markdown_level = len(heading.group(1))
            if markdown_level == 1 and not title_added:
                paragraph = document.add_paragraph(clean_inline(heading.group(2)), style="Title")
                apply_paragraph_font(paragraph, BODY_FONT, Pt(24))
                title_added = True
            else:
                level = min(max(markdown_level - 1, 1), 4)
                paragraph = document.add_heading(clean_inline(heading.group(2)), level=level)
                heading_size = {1: 16, 2: 13, 3: 12, 4: 11}.get(level, 11)
                apply_paragraph_font(paragraph, BODY_FONT, Pt(heading_size))
            in_ordered_list = False
            index += 1
            continue

        bullet = BULLET_RE.match(stripped)
        if bullet:
            paragraph = document.add_paragraph(clean_inline(bullet.group(1)), style="List Bullet")
            apply_paragraph_font(paragraph, BODY_FONT, Pt(11))
            in_ordered_list = False
            index += 1
            continue

        ordered = ORDERED_RE.match(stripped)
        if ordered:
            if not in_ordered_list:
                ordered_num_id = create_numbering_instance(document, "List Number")
            add_numbered_paragraph(document, ordered.group(1), ordered_num_id)
            in_ordered_list = True
            index += 1
            continue

        clean = clean_inline(stripped)
        in_ordered_list = False
        paragraph = document.add_paragraph()
        run = paragraph.add_run(clean)
        apply_run_font(run, BODY_FONT, Pt(11))
        if (
            HEX_LINE_RE.fullmatch(clean)
            or re.search(r"[0-9A-Fa-f]{40,}", clean)
            or "完整帧：" in clean
        ):
            apply_run_font(run, CODE_FONT, Pt(8.5))
            paragraph.paragraph_format.line_spacing = 1.0
            paragraph.paragraph_format.space_after = Pt(3)
        index += 1

    output.parent.mkdir(parents=True, exist_ok=True)
    document.save(str(output))


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        print("Usage: export_md_to_docx.py <source.md> <output.docx>")
        return 1
    source = Path(argv[1]).resolve()
    output = Path(argv[2]).resolve()
    export_markdown(source, output)
    print(output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
