"""压缩 public/lol-assets 里的局内/百科图标，以及界面用到的少量位图。

目标：安装包体积尽量小，同时保证界面里图标的清晰度。
- abilities / items：最长边压到 36px，质量 38~42，统一 WebP（界面展示 16~28px，2x 屏也够用）
- spells：32px，质量 42
- augments：保持 48px（带透明通道，缩小反而更费字节），质量 55
- runes：32px，质量 40
- champions：压到 48px（英雄头像常见展示 24~40px），质量 45
- shanghao-app.jpg 缩到 256px；icon.png 做 256 色量化；sponsor-qr.jpg 轻微降质
可重复运行：已经达到目标尺寸/格式的文件会跳过，避免二次有损压缩。
"""

from __future__ import annotations

import io
import os
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "public"
ASSETS = PUBLIC / "lol-assets"


def save_webp(im: Image.Image, dest: Path, quality: int, alpha_quality: int | None = None) -> None:
    kwargs = {"quality": quality, "method": 6}
    if alpha_quality is not None:
        kwargs["alpha_quality"] = alpha_quality
    im.save(dest, "WEBP", **kwargs)


def shrink_webp_dir(name: str, target: int, quality: int, alpha_quality: int | None = None) -> tuple[int, int]:
    folder = ASSETS / name
    before = after = 0
    for src in sorted(folder.glob("*.webp")):
        size = src.stat().st_size
        before += size
        im = Image.open(src)
        if im.width <= target:
            after += size
            continue
        im = im.convert("RGBA" if im.mode in ("RGBA", "P", "LA") else "RGB")
        im = im.resize((target, target), Image.LANCZOS)
        save_webp(im, src, quality, alpha_quality)
        after += src.stat().st_size
    print(f"{name:10s} {before / 1024:7.1f}KB -> {after / 1024:7.1f}KB")
    return before, after


def convert_png_to_webp(name: str, target: int, quality: int) -> tuple[int, int]:
    folder = ASSETS / name
    before = after = 0
    for src in sorted(folder.glob("*.png")):
        before += src.stat().st_size
        im = Image.open(src).convert("RGBA")
        if im.width > target:
            im = im.resize((target, target), Image.LANCZOS)
        dest = src.with_suffix(".webp")
        save_webp(im, dest, quality, 70)
        src.unlink()
        after += dest.stat().st_size
    print(f"{name:10s} {before / 1024:7.1f}KB -> {after / 1024:7.1f}KB")
    return before, after


def optimize_single_images() -> None:
    app = PUBLIC / "shanghao-app.jpg"
    im = Image.open(app)
    if im.width > 256:
        before = app.stat().st_size
        im.convert("RGB").resize((256, 256), Image.LANCZOS).save(app, "JPEG", quality=82, optimize=True, progressive=True)
        print(f"shanghao-app.jpg {before / 1024:5.1f}KB -> {app.stat().st_size / 1024:5.1f}KB")

    # sponsor-qr.jpg 受 tests/contracts.test.ts 的哈希保护，不能改动

    icon = PUBLIC / "icon.png"
    if icon.stat().st_size > 12000:
        before = icon.stat().st_size
        im = Image.open(icon).convert("RGBA").quantize(colors=256, method=Image.FASTOCTREE)
        buf = io.BytesIO()
        im.save(buf, "PNG", optimize=True)
        icon.write_bytes(buf.getvalue())
        print(f"icon.png         {before / 1024:5.1f}KB -> {icon.stat().st_size / 1024:5.1f}KB")


def main() -> None:
    total_before = total_after = 0
    for args in [
        ("abilities", 36, 38, 40),
        ("items", 36, 42, 40),
        ("augments", 48, 55, 50),
        ("champions", 48, 45, None),
        ("runes", 32, 40, 55),
        ("spells", 32, 42, None),
    ]:
        b, a = shrink_webp_dir(*args)
        total_before += b
        total_after += a
    for name, target, quality in [("runes", 32, 40), ("spells", 32, 42)]:
        b, a = convert_png_to_webp(name, target, quality)
        total_before += b
        total_after += a
    optimize_single_images()
    print(f"TOTAL lol-assets {total_before / 1024:.1f}KB -> {total_after / 1024:.1f}KB")


if __name__ == "__main__":
    main()
