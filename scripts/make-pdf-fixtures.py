#!/usr/bin/env python3
"""Regenerates the small PDF fixtures in src/test/fixtures (needs: pip install reportlab pikepdf pillow).
Keep every file small (tens of KB). The large "needs many range requests" PDF is built in the test itself
(src/test/synthPdf.ts) so no megabytes are committed. See docs/PDF-TESTING.md."""
import io, os, random
from reportlab.pdfgen import canvas
from reportlab.lib.pagesizes import letter
from reportlab.lib.colors import black
import pikepdf
from PIL import Image

OUT = os.path.join(os.path.dirname(__file__), "..", "src", "test", "fixtures")
os.makedirs(OUT, exist_ok=True)
random.seed(1)

def save(name, data):
    with open(os.path.join(OUT, name), "wb") as f:
        f.write(data)
    print(name, len(data))

def pdf(draw, **kw):
    b = io.BytesIO(); c = canvas.Canvas(b, pagesize=letter, pageCompression=1, **kw); draw(c); c.save(); return b.getvalue()

# 1 ordinary
def d1(c):
    c.setFont("Helvetica", 14); c.drawString(72, 700, "Ordinary fixture page one"); c.showPage()
save("ordinary.pdf", pdf(d1))

# 2 multi-page
def d2(c):
    for p in range(1, 13):
        c.setFont("Helvetica", 14); c.drawString(72, 700, f"Multipage fixture page {p}"); c.showPage()
save("multipage.pdf", pdf(d2))

# 4 high resolution image (smooth gradient, so the file stays small)
def d4(c):
    im = Image.linear_gradient("L").resize((3000, 3000)).convert("RGB")
    f = io.BytesIO(); im.save(f, "PNG"); f.seek(0)
    from reportlab.lib.utils import ImageReader
    c.drawImage(ImageReader(f), 36, 100, 540, 540); c.setFont("Helvetica", 12); c.drawString(72, 700, "Hi-res image fixture"); c.showPage()
save("hires-image.pdf", pdf(d4))

# 5 scanned: a JPEG 2000 image per page plus an invisible text layer (render mode 3), PDF 1.6
def scanned():
    p = pikepdf.new()
    for n in range(1, 4):
        im = Image.effect_noise((160, 220), 40).convert("RGB")
        b = io.BytesIO(); im.save(b, "JPEG2000", irreversible=True, quality_mode="rates", quality_layers=[40]); jp2 = b.getvalue()
        s = pikepdf.Stream(p, jp2); s.Type = pikepdf.Name.XObject; s.Subtype = pikepdf.Name.Image
        s.Width = 160; s.Height = 220; s.ColorSpace = pikepdf.Name.DeviceRGB; s.BitsPerComponent = 8; s.Filter = pikepdf.Name.JPXDecode
        p.add_blank_page(page_size=(612, 792))
        pg = p.pages[-1]
        font = p.make_indirect(pikepdf.Dictionary(Type=pikepdf.Name.Font, Subtype=pikepdf.Name.Type1, BaseFont=pikepdf.Name.Helvetica))
        pg.Resources = pikepdf.Dictionary(XObject=pikepdf.Dictionary(Im0=s), Font=pikepdf.Dictionary(F1=font))
        pg.Contents = p.make_stream(f"q 612 0 0 792 0 0 cm /Im0 Do Q BT 3 Tr /F1 24 Tf 72 700 Td (Scanned fixture page {n}) Tj ET".encode())
    b = io.BytesIO(); p.save(b, force_version="1.6"); return b.getvalue()
save("scanned-jpx.pdf", scanned())

# 6 complex text layout: two columns, rotated text, several fonts
def d6(c):
    c.setFont("Times-Roman", 10)
    for col, x in enumerate((50, 320)):
        for i in range(40):
            c.drawString(x, 740 - i * 14, f"Column {col + 1} line {i + 1} the quick brown fox jumps over")
    c.saveState(); c.translate(300, 400); c.rotate(90); c.setFont("Courier-Bold", 18); c.drawString(0, 0, "Rotated heading"); c.restoreState()
    c.showPage()
save("complex-text.pdf", pdf(d6))

# 7 forms, annotations and links
def d7(c):
    c.setFont("Helvetica", 14); c.drawString(72, 740, "Forms fixture")
    c.drawString(72, 700, "Name:")
    c.acroForm.textfield(name="fullname", x=140, y=690, width=200, height=22, borderColor=black, value="Ada", forceBorder=True)
    c.drawString(72, 660, "Agree:")
    c.acroForm.checkbox(name="agree", x=140, y=655, size=16, checked=True, forceBorder=True)
    c.drawString(72, 600, "Visit example.org"); c.linkURL("https://example.org", (72, 595, 200, 615), relative=0)
    c.bookmarkPage("target"); c.showPage()
    c.setFont("Helvetica", 14); c.drawString(72, 700, "Second page"); c.linkRect("", "target", (72, 690, 200, 712), relative=0); c.showPage()
save("forms-links.pdf", pdf(d7))

# 8 bookmarks and tagged structure
def d8(c):
    for i in range(1, 4):
        c.setFont("Helvetica-Bold", 20); c.drawString(72, 700, f"Chapter {i}")
        key = f"ch{i}"; c.bookmarkPage(key); c.addOutlineEntry(f"Chapter {i}", key, level=0); c.showPage()
b = io.BytesIO(); c = canvas.Canvas(b, pagesize=letter); d8(c); c.showOutline(); c.save()
with pikepdf.open(io.BytesIO(b.getvalue())) as p:
    doc_el = p.make_indirect(pikepdf.Dictionary(Type=pikepdf.Name.StructElem, S=pikepdf.Name.Document))
    root = p.make_indirect(pikepdf.Dictionary(Type=pikepdf.Name.StructTreeRoot, K=doc_el))
    doc_el.P = root
    p.Root.StructTreeRoot = root
    p.Root.MarkInfo = pikepdf.Dictionary(Marked=True)
    p.Root.Lang = pikepdf.String("en-US")
    o = io.BytesIO(); p.save(o, force_version="1.6"); save("bookmarks-tagged.pdf", o.getvalue())
