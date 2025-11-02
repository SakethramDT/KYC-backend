#!/usr/bin/env python3
# -*- coding: utf-8 -*-

"""
Generate UAE KYC PDF with:
- Header/footer boxes
- Centered watermark
- Single-page border
- Applicant + OCR sections
- Documents (front/back/selfie) in square cells (no distortion)
- Inline progress bars
- Final decision with Verified/Rejected badge BELOW the table
- Image inputs can be file paths OR base64 strings (including data: URLs)

Usage (from Node or shell):
python3 generate_uae_kyc_report.py \
  --input /path/to/user.json \
  --output /path/to/out.pdf \
  --watermark assets/watermark.png \
  --emblem assets/uae_emblem.png \
  --verified assets/verified.png \
  --rejected assets/rejected.png \
  --location "Abu Dhabi, UAE"
"""
# add these imports
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.lib.enums import TA_RIGHT
import arabic_reshaper
from bidi.algorithm import get_display
# translation + Arabic shaping
from googletrans import Translator

import os
import io
import re
import json
import base64
import argparse
from datetime import datetime

from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, Image
from reportlab.lib.pagesizes import A4
from reportlab.lib import colors
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.graphics.shapes import Drawing, Rect
from reportlab.lib.utils import ImageReader




# register a TTF that supports Arabic (adjust path if needed)
FONT_PATH = os.path.join(os.path.dirname(__file__), "assets", "fonts", "NotoNaskhArabic-Regular.ttf")
if os.path.exists(FONT_PATH):
    try:
        pdfmetrics.registerFont(TTFont("NotoArabic", FONT_PATH))
    except Exception as e:
        print("Failed to register Arabic font:", e)
else:
    print("Arabic font not found at", FONT_PATH)


# ------------------------- CLI -------------------------
parser = argparse.ArgumentParser(description="Generate UAE KYC PDF Report")
parser.add_argument("--input", required=True, help="Path to JSON file with user data")
parser.add_argument("--output", required=True, help="Output PDF path")
parser.add_argument("--watermark", required=True, help="Watermark logo path")
parser.add_argument("--emblem", required=True, help="UAE emblem path")
parser.add_argument("--verified", required=True, help="Verified badge path")
parser.add_argument("--rejected", required=True, help="Rejected badge path")
parser.add_argument("--location", default="Abu Dhabi, UAE", help="Location text")
args = parser.parse_args()

# ------------------------- Styles -------------------------
styles = getSampleStyleSheet()
if "SectionHeader" not in styles:
    styles.add(ParagraphStyle(
        name="SectionHeader", fontSize=14, textColor=colors.HexColor("#006400"),
        spaceAfter=10, leading=16, fontName="Helvetica-Bold"
    ))
#styles.add(ParagraphStyle(name="ArabicText", fontName="Helvetica", fontSize=12, leading=16))
styles.add(ParagraphStyle(
    name="ArabicText",
    fontName="NotoArabic",    # registered font name above
    fontSize=12,
    leading=14,
    alignment=TA_RIGHT,       # right-to-left text alignment
))

# ------------------------- Helpers -------------------------
_DATA_URL_RE = re.compile(r"^data:[^;]+;base64,", re.IGNORECASE)


def render_arabic(text):
    """Reshape and bidi-reorder Arabic text for ReportLab."""
    if not text:
        return ""
    try:
        reshaped = arabic_reshaper.reshape(str(text))
        bidi_text = get_display(reshaped)
        return bidi_text
    except Exception as e:
        # fallback: return original text so something still prints
        print("Arabic rendering fallback:", e)
        return text


def _to_imagereader(source: str):
    """
    Accepts a file path or a base64 string (with/without data: URL prefix),
    returns an ImageReader or raises.
    """
    if not source:
        raise ValueError("empty image source")

    # File path
    if isinstance(source, str) and os.path.exists(source):
        return ImageReader(source)

    # Base64
    s = source
    if isinstance(source, str) and _DATA_URL_RE.match(source):
        s = _DATA_URL_RE.sub("", source)

    try:
        # Heuristic: if looks like base64, try decode
        if isinstance(s, str):
            raw = base64.b64decode(s, validate=False)
        else:
            raw = s
        return ImageReader(io.BytesIO(raw))
    except Exception as e:
        # Last chance: maybe it was a path that doesn't exist
        raise ValueError(f"Unsupported image source; not a file or base64. {e}")

def progress_bar_row(label, percent, color=colors.green, bar_width=220, bar_height=12):
    d = Drawing(bar_width, bar_height)
    d.add(Rect(0, 0, bar_width, bar_height, fillColor=colors.lightgrey, strokeColor=colors.grey))
    try:
        p = float(percent)
    except (TypeError, ValueError):
        p = 0.0
    p = max(0.0, min(100.0, p))
    filled = (p / 100.0) * bar_width
    d.add(Rect(0, 0, filled, bar_height, fillColor=color, strokeColor=color))
    return [Paragraph(label, styles["Normal"]), d, Paragraph(f"{int(p)}%", styles["Normal"])]

def fit_image_centered_square_from_source(source, square_size):
    """
    Build a square flowable cell with the image centered & scaled to fit (no distortion).
    Source can be a file path or base64 string.
    """
    try:
        ir = _to_imagereader(source)
        orig_w, orig_h = ir.getSize()
        scale = min(square_size / orig_w, square_size / orig_h)
        new_w, new_h = orig_w * scale, orig_h * scale

        img = Image(ir.fp, width=new_w, height=new_h)
        cell = Table([[img]], colWidths=[square_size], rowHeights=[square_size])
        cell.setStyle(TableStyle([
            ("ALIGN", (0,0), (-1,-1), "CENTER"),
            ("VALIGN",(0,0), (-1,-1), "MIDDLE"),
            ("BOX",   (0,0), (-1,-1), 0.25, colors.grey),
            ("BACKGROUND", (0,0), (-1,-1), colors.whitesmoke),
        ]))
        return cell
    except Exception:
        return Paragraph("N/A", styles["Normal"])

def add_header_footer_watermark(canvas, doc):
    canvas.saveState()

    # Border
    margin = 15
    canvas.setStrokeColor(colors.black)
    canvas.setLineWidth(1)
    canvas.rect(margin, margin, A4[0]-2*margin, A4[1]-2*margin, stroke=1, fill=0)

    # Watermark (centered 400x400)
    if os.path.exists(args.watermark):
        canvas.setFillAlpha(0.07)
        canvas.drawImage(args.watermark, A4[0]/2 - 200, A4[1]/2 - 200, width=400, height=400, mask="auto")
        canvas.setFillAlpha(1)

    # Header box
    header_h = 100
    canvas.setFillColor(colors.whitesmoke)
    canvas.rect(20, A4[1]-header_h-20, A4[0]-40, header_h, fill=True, stroke=False)

    if os.path.exists(args.emblem):
        canvas.drawImage(args.emblem, 40, A4[1]-header_h, width=70, height=70, mask="auto")

    canvas.setFont("Helvetica-Bold", 14)
    canvas.setFillColor(colors.black)
    canvas.drawCentredString(A4[0]/2, A4[1]-60, "United Arab Emirates")
    canvas.setFont("Helvetica-Bold", 12)
    canvas.drawCentredString(A4[0]/2, A4[1]-80, "Federal Authority for Identity and Citizenship")

    # Header right: location + timestamp
    canvas.setFont("Helvetica-Bold", 10)
    canvas.drawRightString(A4[0]-50, A4[1]-60, args.location)
    canvas.drawRightString(A4[0]-50, A4[1]-80, datetime.now().strftime("%Y-%m-%d %H:%M:%S"))

    # Footer box
    footer_h = 40
    canvas.setFillColor(colors.whitesmoke)
    canvas.rect(20, 20, A4[0]-40, footer_h, fill=True, stroke=False)

    canvas.setFont("Helvetica", 9)
    canvas.setFillColor(colors.black)
    canvas.drawCentredString(A4[0]/2, 35, "Confidential - For Official Use Only | Generated by Secure KYC Platform")

    canvas.restoreState()

# ------------------------- Build -------------------------
def build_pdf(user, out_path):
    doc = SimpleDocTemplate(
        out_path, pagesize=A4,
        topMargin=150, bottomMargin=80, leftMargin=40, rightMargin=40
    )
    elements = []

    # Title
    elements.append(Paragraph("<b>KYC Verification Report</b>", styles["Title"]))
    elements.append(Spacer(1, 16))

    # Applicant Info
    elements.append(Paragraph("Applicant Information", styles["SectionHeader"]))
    info = [
        ["Id Number", user.get("user_id")],
        ["KYC ID", user.get("kyc_id")],
        ["Name", user.get("name")],
        ["Email", user.get("email")],
        ["Nationality", user.get("nationality")],
        ["Date of Birth", user.get("dob")],
        ["Gender",user.get("gender")],
        ["Issue Date", user.get("issued")],
        ["Expiry Date", user.get("expiry")],
        ["Created At", user.get("created_at")],
        ["Status", user.get("status")],
    ]
    t = Table(info, colWidths=[150, 300])
    t.setStyle(TableStyle([
        ("GRID",(0,0),(-1,-1),0.5,colors.grey),
        ("BACKGROUND",(0,0),(-1,0),colors.HexColor("#d9ead3"))
    ]))
    elements.append(t)
    elements.append(Spacer(1, 50))

    # OCR details
    elements.append(Paragraph("OCR Extracted Details", styles["SectionHeader"]))
    ocr_tbl = Table([
        ["ID Number", user.get("ocr_id")],
        ["Full Name (Arabic)", Paragraph(render_arabic(user.get("ocr_name_ar","")), styles["ArabicText"])],
        ["Full Name (English)", user.get("ocr_name_en")],
        ["Date of Birth", user.get("ocr_dob")],
        ["Date of Issue", user.get("ocr_issue")],
        ["Date of Expiry", user.get("ocr_expiry")],
        ["Issuing State Code", user.get("ocr_code")],
        ["Issuing State Name", user.get("ocr_issue_state")],
        ["Nationality", user.get("ocr_nat")],
        ["Nationality (Arabic)", Paragraph(render_arabic(user.get("ocr_nat_ar","")), styles["ArabicText"])],
    ], colWidths=[200, 250])
    ocr_tbl.setStyle(TableStyle([
        ("GRID",(0,0),(-1,-1),0.5,colors.grey),
        ("BACKGROUND",(0,0),(-1,0),colors.HexColor("#f2f2f2"))
    ]))
    elements.append(ocr_tbl)
    elements.append(Spacer(1, 70))
   
    

    # Documents (square cells, file paths or base64 accepted)
    elements.append(Paragraph("Document Verification", styles["SectionHeader"]))
    S = 130
    front_cell  = fit_image_centered_square_from_source(user.get("doc_front"), S)
    back_cell   = fit_image_centered_square_from_source(user.get("doc_back"),  S)
    selfie_cell = fit_image_centered_square_from_source(user.get("selfie"),    S)

    docs_tbl = Table([
        [Paragraph("Document Front", styles["Normal"]),
         Paragraph("Document Back", styles["Normal"]),
         Paragraph("Selfie", styles["Normal"])],
        [front_cell, back_cell, selfie_cell]
    ], colWidths=[S, S, S], rowHeights=[18, S])
    docs_tbl.setStyle(TableStyle([
        ("GRID",(0,0),(-1,-1),0.5,colors.grey),
        ("BACKGROUND",(0,0),(-1,0),colors.HexColor("#eef5ff")),
        ("ALIGN",(0,0),(-1,-1),"CENTER"),
        ("VALIGN",(0,0),(-1,-1),"MIDDLE"),
    ]))
    elements.append(docs_tbl)
    elements.append(Spacer(1, 25))

    # Verification results (inline bars)
    #elements.append(Paragraph("Automated Verification Results", styles["SectionHeader"]))
    #bar_tbl = Table([
    #    progress_bar_row("Liveness Detection", user.get("liveness", 0), color=colors.green),
    #    progress_bar_row("Face Matching 1:1", user.get("face1", 0), color=colors.red),
    #    progress_bar_row("Face Matching 1:N", user.get("faceN", 0), color=colors.orange),
    #], colWidths=[150, 220, 50])
    #bar_tbl.setStyle(TableStyle([
    #   ("VALIGN",(0,0),(-1,-1),"MIDDLE"),
    #   ("ALIGN",(1,0),(1,-1),"CENTER"),
    #   ("ALIGN",(2,0),(2,-1),"RIGHT")
    #]))
    #elements.append(bar_tbl)
    #elements.append(Spacer(1, 16))

    # Final decision
    elements.append(Paragraph("Final Decision", styles["SectionHeader"]))
    dec_tbl = Table([["Status", user.get("status")],
                     ["Reviewed By", user.get("reviewed_by")]], colWidths=[200, 200])
    dec_tbl.setStyle(TableStyle([("GRID",(0,0),(-1,-1),0.5,colors.grey)]))
    elements.append(dec_tbl)
    elements.append(Spacer(1, 10))

    # Badge below the table
    badge_path = args.verified if (user.get("status") == "completed") else args.rejected
    if os.path.exists(badge_path):
        badge = Image(badge_path, width=90, height=90)
        center_tbl = Table([[badge]], colWidths=[400])
        center_tbl.setStyle(TableStyle([("ALIGN",(0,0),(-1,-1),"CENTER")]))
        elements.append(center_tbl)

    elements.append(Spacer(1, 20))
    doc.build(elements, onFirstPage=add_header_footer_watermark, onLaterPages=add_header_footer_watermark)
    
    
# ------------------------- Main -------------------------
with open(args.input, "r", encoding="utf-8") as f:
    user_data = json.load(f)

# NOTE: If your React/Node sends base64 strings for doc_front/doc_back/selfie,
# this script will detect and render them. File paths still work as before.
build_pdf(user_data, args.output)
