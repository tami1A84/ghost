"""「ゴースト」のアプリアイコンを書き出す。

ホーム画面とタブのアイコンは、白い地を残さず、粘土の色を端まで（オーナーの依頼、2026-12-23）。
  .ghost/materials/app-icon-square.jpg    元の絵の粘土の地を端まで延ばした正方形
  .ghost/materials/app-icon-maskable.jpg  同じものを引きにして、被写体を安全な円に収めたもの
アプリの中の画面で見せる絵（art-*.png）は、元の絵（app-icon-source.jpg）を縮めるだけ。
被写体は描き直さず、色も変えず、角丸も付けない（OSが付ける）。

    python3 scripts/build-icons.py

必要なもの：Pillow と NumPy。
"""
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
MATERIALS = ROOT / '.ghost' / 'materials'
OUT = ROOT / 'public' / 'icons'
ART = []  # アプリの中の画面で使う大きさ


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
    square = Image.open(MATERIALS / 'app-icon-square.jpg').convert('RGB')
    for name, size in [('apple-touch-icon.png', 180), ('favicon-32.png', 32), ('icon-192.png', 192), ('icon-512.png', 512)]:
        square.resize((size, size), Image.LANCZOS).save(OUT / name, optimize=True)
    maskable = Image.open(MATERIALS / 'app-icon-maskable.jpg').convert('RGB')
    maskable.resize((512, 512), Image.LANCZOS).save(OUT / 'icon-512-maskable.png', optimize=True)
    src = Image.open(MATERIALS / 'app-icon-source.jpg').convert('RGB')
    for size in ART:
        src.resize((size, size), Image.LANCZOS).save(OUT / f'art-{size}.png', optimize=True)
    # 初回の画面は地が黒いので、粘土の板だけを切り抜いたもの
    tile(src).resize((336, 336), Image.LANCZOS).save(OUT / 'welcome.webp', 'WEBP', quality=90, method=6)


if __name__ == '__main__':
    main()
