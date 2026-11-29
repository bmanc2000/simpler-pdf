"""Generates build/icon.png (1024px), build/icons/<size>.png (Linux) and build/icon.ico from a simple vector-like drawing (needs Pillow).

Then refresh the bundle icons: npx tauri icon build/icon.png -o src-tauri/icons
"""
from pathlib import Path

from PIL import Image, ImageDraw

S = 1024
OUT = Path(__file__).resolve().parent.parent / "build"


# "Page stack" in Jade teal: two pages, front and back, on a rounded tile.
# Keep in sync with src/ui/brand.ts (the in-app SVG of the same mark).
JADE = (14, 116, 104, 255)  # #0E7468
MINT = (200, 236, 230, 255)  # #C8ECE6
INK = (11, 37, 35, 255)  # #0B2523
WHITE = (255, 255, 255, 255)
JADE_ON_WHITE_55 = (122, 179, 172, 255)  # JADE at 55% over white


def draw(size: int) -> Image.Image:
    k = size / 100
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    def box(x, y, w, h, r, fill):
        d.rounded_rectangle([x * k, y * k, (x + w) * k, (y + h) * k], radius=r * k, fill=fill)

    box(0, 0, 100, 100, 22, JADE)  # tile
    box(36, 15, 40, 54, 6, MINT)  # back page
    box(24, 28, 42, 57, 6, WHITE)  # front page
    box(32, 44, 26, 5, 2.5, JADE)  # text lines
    box(32, 54, 19, 5, 2.5, JADE_ON_WHITE_55)
    box(32, 64, 12, 5, 2.5, INK)
    return img


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    big = draw(S * 2).resize((S, S), Image.LANCZOS)
    big.save(OUT / "icon.png")
    (OUT / "icons").mkdir(exist_ok=True)
    for size in (16, 24, 32, 48, 64, 128, 256, 512):
        draw(size * 4).resize((size, size), Image.LANCZOS).save(OUT / "icons" / f"{size}x{size}.png")
    big.save(OUT / "icon.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    print("icons written to", OUT)
