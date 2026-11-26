"""Generates build/icon.png (1024px), build/icons/<size>.png (Linux) and build/icon.ico from a simple vector-like drawing (needs Pillow)."""
from pathlib import Path

from PIL import Image, ImageDraw

S = 1024
OUT = Path(__file__).resolve().parent.parent / "build"


def draw(size: int) -> Image.Image:
    k = size / S
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    # Rounded blue tile
    d.rounded_rectangle([40 * k, 40 * k, 984 * k, 984 * k], radius=200 * k, fill=(37, 99, 235, 255))
    # White page with folded corner
    x0, y0, x1, y1, fold = 270 * k, 180 * k, 754 * k, 844 * k, 150 * k
    d.polygon([(x0, y0), (x1 - fold, y0), (x1, y0 + fold), (x1, y1), (x0, y1)], fill=(255, 255, 255, 255))
    d.polygon([(x1 - fold, y0), (x1 - fold, y0 + fold), (x1, y0 + fold)], fill=(191, 210, 250, 255))
    # Text lines
    for i, width in enumerate([330, 380, 300, 380, 250]):
        y = 400 * k + i * 80 * k
        d.rounded_rectangle([340 * k, y, (340 + width) * k, y + 34 * k], radius=17 * k, fill=(37, 99, 235, 255) if i == 0 else (148, 163, 184, 255))
    return img


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    big = draw(S)
    big.save(OUT / "icon.png")
    (OUT / "icons").mkdir(exist_ok=True)
    for size in (16, 24, 32, 48, 64, 128, 256, 512):
        draw(size * 4).resize((size, size), Image.LANCZOS).save(OUT / "icons" / f"{size}x{size}.png")
    big.save(OUT / "icon.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    print("icons written to", OUT)
