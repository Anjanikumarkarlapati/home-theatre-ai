"""Generate anti-aliased CineQ Atelier Emblem PNG & ICO assets using Pillow."""

from __future__ import annotations

import math
from pathlib import Path

from PIL import Image, ImageDraw

OUT_DIR = Path(__file__).resolve().parents[1] / "web" / "public"


def draw_emblem(size: int, *, maskable: bool = False) -> Image.Image:
    scale = 4
    s = size * scale
    img = Image.new("RGBA", (s, s), (11, 11, 15, 255))
    draw = ImageDraw.Draw(img, "RGBA")

    # Subtle radial glow backdrop
    cx = cy = s // 2
    for r_step in range(18, 0, -1):
        rr = int(s * 0.46 * (r_step / 18))
        alpha = int(4 + (18 - r_step) * 0.9)
        draw.ellipse((cx - rr, cy - rr, cx + rr, cy + rr), fill=(36, 30, 22, alpha))

    pad = int(s * (0.14 if maskable else 0.04))
    radius = int(s * (0.0 if maskable else 0.24))
    if not maskable:
        draw.rounded_rectangle(
            (pad, pad, s - pad, s - pad),
            radius=radius,
            fill=(12, 12, 16, 255),
            outline=(212, 175, 55, 200),
            width=max(2, int(s * 0.023)),
        )
    else:
        ring_pad = int(s * 0.14)
        draw.ellipse(
            (ring_pad, ring_pad, s - ring_pad, s - ring_pad),
            outline=(212, 175, 55, 165),
            width=max(2, int(s * 0.02)),
        )

    # Outer C aperture arc (gold/ivory)
    arc_r = int(s * (0.24 if maskable else 0.265))
    arc_w = max(4, int(s * (0.088 if maskable else 0.096)))
    box = (cx - arc_r - int(s * 0.015), cy - arc_r - int(s * 0.015), cx + arc_r - int(s * 0.015), cy + arc_r - int(s * 0.015))
    draw.arc(box, start=42, end=318, fill=(244, 214, 125, 255), width=arc_w)

    # Rounded end caps on C arc
    acx = cx - int(s * 0.015)
    acy = cy - int(s * 0.015)
    mid_r = arc_r - arc_w * 0.5
    for deg in (42, 318):
        rad = math.radians(deg)
        ex = acx + mid_r * math.cos(rad)
        ey = acy + mid_r * math.sin(rad)
        cap_r = arc_w * 0.5
        draw.ellipse((ex - cap_r, ey - cap_r, ex + cap_r, ey + cap_r), fill=(244, 214, 125, 255))

    # Inner focal play prism (ivory white)
    p_left = acx - int(s * 0.055)
    p_right = acx + int(s * 0.105)
    p_half_h = int(s * 0.092)
    draw.polygon([(p_left, acy - p_half_h), (p_right, acy), (p_left, acy + p_half_h)], fill=(255, 255, 255, 248))

    # Jewel-crimson Q tail blade
    q1 = (acx + int(s * 0.085), acy + int(s * 0.08))
    q2 = (acx + int(s * 0.255), acy + int(s * 0.255))
    qw = max(4, int(s * 0.086))
    draw.line((q1, q2), fill=(229, 9, 20, 255), width=qw)
    for pt in (q1, q2):
        r = qw * 0.5
        draw.ellipse((pt[0] - r, pt[1] - r, pt[0] + r, pt[1] + r), fill=(229, 9, 20, 255))
    dot_r = max(2, int(s * 0.028))
    draw.ellipse((q2[0] - dot_r, q2[1] - dot_r, q2[0] + dot_r, q2[1] + dot_r), fill=(247, 223, 141, 255))

    return img.resize((size, size), Image.Resampling.LANCZOS)


def main() -> int:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for name, sz, maskable in (
        ("pwa-192x192.png", 192, False),
        ("pwa-512x512.png", 512, False),
        ("pwa-maskable-512x512.png", 512, True),
        ("apple-touch-icon.png", 180, False),
    ):
        draw_emblem(sz, maskable=maskable).save(OUT_DIR / name, format="PNG", optimize=True)
    ico_img = draw_emblem(64, maskable=False)
    ico_img.save(OUT_DIR / "favicon.ico", format="ICO", sizes=[(16, 16), (32, 32), (48, 48), (64, 64)])
    print("Generated CineQ icons in", OUT_DIR)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
