"""「ゴースト」のアプリアイコンを書き出す。

元の絵（.ghost/materials/app-icon-source.jpg、1024×1024、粘土の鳥）を縮めるだけ。
描き直さず、色も変えず、角丸も付けない（OSが付ける）。地は白のまま、透過にしない（家族のアプリと同じ）。
初回の画面は地が黒いので、粘土の板だけを切り抜いたもの（welcome.webp）を使う。

    python3 scripts/build-icons.py

必要なもの：Pillow と NumPy。
"""
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / '.ghost' / 'materials' / 'app-icon-source.jpg'
OUT = ROOT / 'public' / 'icons'
GROUND = (255, 255, 255)  # 元の絵の地の白


def tile(src: Image.Image) -> Image.Image:
    """白い地と影を抜いて、粘土の板だけにする（考え方は @twig の scripts/build-icons.py と同じ）。"""
    a = np.asarray(src).astype(np.float32)
    mn = a.min(2)
    core = Image.fromarray((((a.max(2) - mn) >= 14) * 255).astype(np.uint8)).filter(ImageFilter.MedianFilter(5))
    ImageDraw.floodfill(core, (0, 0), 128)
    mask = Image.fromarray(((np.asarray(core) != 128) * 255).astype(np.uint8))
    mask = mask.filter(ImageFilter.MaxFilter(21)).filter(ImageFilter.MinFilter(21))  # 暗いすきまを埋める
    mask = mask.filter(ImageFilter.MinFilter(5)).filter(ImageFilter.GaussianBlur(1.2))
    out = src.convert('RGBA')
    out.putalpha(mask)
    x0, y0, x1, y1 = mask.getbbox()
    side = max(x1 - x0, y1 - y0)
    square = Image.new('RGBA', (side, side))
    square.paste(out.crop((x0, y0, x1, y1)), ((side - x1 + x0) // 2, (side - y1 + y0) // 2))
    return square


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    src = Image.open(SRC).convert('RGB')
    for name, size in [('apple-touch-icon.png', 180), ('favicon-32.png', 32), ('icon-192.png', 192), ('icon-512.png', 512)]:
        src.resize((size, size), Image.LANCZOS).save(OUT / name, optimize=True)
    # maskable：絵を76%に縮めて白い地の中央に（どの形に切り抜かれても絵が欠けない）
    canvas = Image.new('RGB', (512, 512), GROUND)
    inner = round(512 * 0.76)
    canvas.paste(src.resize((inner, inner), Image.LANCZOS), ((512 - inner) // 2, (512 - inner) // 2))
    canvas.save(OUT / 'icon-512-maskable.png', optimize=True)
    tile(src).resize((336, 336), Image.LANCZOS).save(OUT / 'welcome.webp', 'WEBP', quality=90, method=6)


if __name__ == '__main__':
    main()
