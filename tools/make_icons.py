#!/usr/bin/env python3
"""Generate crisp flat icons for Console AI Debugger (stdlib only).
Dark rounded square + green terminal prompt glyph (> _), GitHub-Dark palette.
"""
import zlib, struct, os, math

OUT = os.path.join(os.path.dirname(__file__), "..", "icons")
os.makedirs(OUT, exist_ok=True)

BG = (13, 17, 23)        # #0D1117
BORDER = (48, 54, 61)    # #30363D
GREEN = (63, 185, 80)    # #3FB950


def seg_dist(px, py, ax, ay, bx, by):
    dx, dy = bx - ax, by - ay
    l2 = dx * dx + dy * dy
    t = 0.0 if l2 == 0 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / l2))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


def clamp01(v):
    return 0.0 if v < 0 else (1.0 if v > 1 else v)


def mix(c1, c2, a):
    return tuple(c1[i] + (c2[i] - c1[i]) * a for i in range(3))


def make(size):
    S = float(size)
    half = S / 2.0
    rad = 0.22 * S
    stroke = max(1.4, 0.09 * S)
    bw = max(1.0, 0.025 * S)
    segs = [
        (0.26 * S, 0.33 * S, 0.48 * S, 0.50 * S),
        (0.48 * S, 0.50 * S, 0.26 * S, 0.67 * S),
        (0.57 * S, 0.67 * S, 0.76 * S, 0.67 * S),
    ]
    rows = []
    for y in range(size):
        row = bytearray()
        for x in range(size):
            px, py = x + 0.5, y + 0.5
            # rounded-rect SDF (negative inside)
            qx = abs(px - half) - (half - rad)
            qy = abs(py - half) - (half - rad)
            d = math.hypot(max(qx, 0), max(qy, 0)) + min(max(qx, qy), 0) - rad
            a_out = clamp01(0.5 - d)                      # shape coverage
            col = BG
            if size >= 32:                                # inner border ring
                a_band = clamp01(min(-d, d + bw) + 0.5)
                col = mix(col, BORDER, a_band)
            a_g = 0.0                                     # glyph strokes
            for (ax, ay, bx, by) in segs:
                a_g = max(a_g, clamp01(stroke / 2 + 0.6 - seg_dist(px, py, ax, ay, bx, by)))
            col = mix(col, GREEN, a_g)
            r, g, b = (int(round(v)) for v in col)
            row += struct.pack("BBBB", r, g, b, int(round(a_out * 255)))
        rows.append(bytes(row))
    raw = b"".join(b"\x00" + r for r in rows)

    def chunk(t, data):
        return struct.pack(">I", len(data)) + t + data + struct.pack(">I", zlib.crc32(t + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")
    path = os.path.join(OUT, "icon%d.png" % size)
    with open(path, "wb") as f:
        f.write(png)
    print("wrote", path, len(png), "bytes")


for s in (16, 32, 48, 128):
    make(s)
