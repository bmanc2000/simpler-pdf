"""Generates the PDFs used by the end-to-end tests (requires reportlab)."""
from pathlib import Path

from reportlab.lib.pagesizes import A4, landscape, letter
from reportlab.pdfbase.pdfdoc import PDFString
from reportlab.pdfgen import canvas

OUT = Path(__file__).parent


def sample():
    c = canvas.Canvas(str(OUT / "sample.pdf"), pagesize=letter)
    c.setTitle("Simple PDF Sample")
    c.setAuthor("Simple PDF tests")
    sizes = [letter, letter, landscape(A4), letter, letter]
    for index, size in enumerate(sizes, start=1):
        c.setPageSize(size)
        w, h = size
        key = f"page{index}"
        c.bookmarkPage(key)
        c.setFont("Helvetica-Bold", 28)
        c.drawString(72, h - 100, f"Chapter {index}")
        c.setFont("Helvetica", 12)
        for line in range(20):
            c.drawString(72, h - 140 - line * 18, f"Line {line + 1} of page {index}. The quick brown fox jumps over the lazy dog.")
        if index == 2:
            c.drawString(72, 120, "Unique needle: zebracorn")
            c.linkAbsolute("Go to chapter 4", "page4", (72, 90, 250, 105))
            c.drawString(72, 92, "Go to chapter 4 (internal link)")
        c.addOutlineEntry(f"Chapter {index}", key, level=0, closed=False)
        if index == 1:
            c.bookmarkHorizontalAbsolute("page1-intro", h - 140)
            c.addOutlineEntry("Introduction", "page1-intro", level=1)
        if index in (1, 3):
            c.textAnnotation(f"Reviewer note on page {index}", Rect=(400, h - 120, 420, h - 100), relative=0, T=PDFString("Alice Reviewer"))
        c.showPage()
    c.save()


def second():
    c = canvas.Canvas(str(OUT / "second.pdf"), pagesize=letter)
    c.setTitle("Second Document")
    for index in range(1, 4):
        c.setFont("Helvetica-Bold", 28)
        c.drawString(72, 700, f"Second document, page {index}")
        c.setFont("Helvetica", 12)
        c.drawString(72, 660, "Searchable word: platypus")
        c.showPage()
    c.save()


def protected():
    c = canvas.Canvas(str(OUT / "protected.pdf"), pagesize=letter, encrypt="secret")
    c.setFont("Helvetica", 24)
    c.drawString(72, 700, "Top secret content")
    c.showPage()
    c.save()


def encrypted_variants():
    """Same content under the encryption schemes found in the wild (via pypdf)."""
    from pypdf import PdfReader, PdfWriter

    base = OUT / "sample.pdf"
    variants = {
        # Modern Acrobat default (PDF 2.0 / AES-256), with a non-ASCII password.
        "protected-aes256.pdf": dict(user_password="pässwörd", owner_password="owner-256", algorithm="AES-256"),
        "protected-aes128.pdf": dict(user_password="secret", owner_password="owner-128", algorithm="AES-128"),
        # Opens without a password; the owner password only restricts permissions (no printing/copying).
        "restricted-owner-only.pdf": dict(user_password="", owner_password="owner-only", algorithm="AES-128", permissions_flag=0),
    }
    for name, options in variants.items():
        writer = PdfWriter(clone_from=PdfReader(base))
        writer.encrypt(**options)
        with open(OUT / name, "wb") as fh:
            writer.write(fh)


if __name__ == "__main__":
    sample()
    second()
    protected()
    encrypted_variants()
    print("fixtures written to", OUT)
