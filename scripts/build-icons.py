"""「ゴースト」のアプリアイコンを書き出す。

.ghost/materials/app-icon-source.jpg（オーナーの粘土の絵、1024×1024）があれば、縮めるだけ。描き直さない。
まだないあいだは、舞台と同じ1本の線の仮の絵を描く。

    python3 scripts/build-icons.py

必要なもの：Pillow。
"""
import math
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / '.ghost' / 'materials' / 'app-icon-source.jpg'
OUT = ROOT / 'public' / 'icons'


def placeholder() -> Image.Image:
    img = Image.new('RGB', (1024, 1024), (3, 14, 19))
    draw = ImageDraw.Draw(img)
    points = []
    for i in range(141):
        t = i / 140
        env = math.exp(-((t - 0.42) ** 2) / (2 * 0.13**2))
        spike = abs(math.sin(t * 95) * 0.5 + math.cos(t * 173) * 0.5) ** 1.6
        points.append((560 - 300 * env * spike, 150 + 724 * t))
    draw.line(points, fill=(232, 242, 184), width=12, joint='curve')
    return img


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    src = Image.open(SRC).convert('RGB') if SRC.exists() else placeholder()
    ground = src.getpixel((4, 4))
    for name, size in [('apple-touch-icon.png', 180), ('favicon-32.png', 32), ('icon-192.png', 192), ('icon-512.png', 512)]:
        src.resize((size, size), Image.LANCZOS).save(OUT / name, optimize=True)
    # maskable：絵を76%に縮めて中央に（どの形に切り抜かれても絵が欠けない）
    canvas = Image.new('RGB', (512, 512), ground)
    inner = round(512 * 0.76)
    canvas.paste(src.resize((inner, inner), Image.LANCZOS), ((512 - inner) // 2, (512 - inner) // 2))
    canvas.save(OUT / 'icon-512-maskable.png', optimize=True)


if __name__ == '__main__':
    main()
