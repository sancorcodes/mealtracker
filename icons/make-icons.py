#!/usr/bin/env python3
"""Generate the app's PNG icons with no third-party dependencies.

The mark is a ring (the calorie progress ring from the app's totals bar) with a
gap at the top, drawn on the app's green. Rendered at 4x and box-filtered down so
the curves are smooth.
"""
import math
import struct
import zlib
from pathlib import Path

HERE = Path(__file__).parent

BG = (47, 111, 78)        # --accent
FG = (255, 255, 255)
DIM = (150, 190, 168)     # the "unfilled" part of the ring

SS = 4                    # supersample factor


def render(size, *, maskable=False):
    n = size * SS
    cx = cy = n / 2.0
    # Maskable icons get cropped to a circle by the launcher, so keep the mark
    # inside the safe zone (80% of the width) when that's what we're drawing.
    scale = 0.62 if maskable else 0.74
    r_out = n * scale / 2.0
    r_in = r_out * 0.66

    px = bytearray(n * n * 3)

    def put(i, rgb):
        px[i] = rgb[0]
        px[i + 1] = rgb[1]
        px[i + 2] = rgb[2]

    for y in range(n):
        dy = y + 0.5 - cy
        for x in range(n):
            dx = x + 0.5 - cx
            i = (y * n + x) * 3
            d = math.hypot(dx, dy)
            if r_in <= d <= r_out:
                # Angle measured clockwise from 12 o'clock.
                a = (math.degrees(math.atan2(dx, -dy))) % 360
                # Filled arc for ~78% of the way round, leaving a clear gap.
                put(i, FG if a <= 280 else DIM)
            else:
                put(i, BG)

    # Box-filter down to the requested size.
    out = bytearray(size * size * 3)
    for y in range(size):
        for x in range(size):
            r = g = b = 0
            for sy in range(SS):
                base = ((y * SS + sy) * n + x * SS) * 3
                for sx in range(SS):
                    j = base + sx * 3
                    r += px[j]
                    g += px[j + 1]
                    b += px[j + 2]
            k = SS * SS
            o = (y * size + x) * 3
            out[o] = r // k
            out[o + 1] = g // k
            out[o + 2] = b // k
    return bytes(out)


def write_png(path, size, rgb):
    raw = b''.join(
        b'\x00' + rgb[y * size * 3:(y + 1) * size * 3] for y in range(size)
    )

    def chunk(tag, data):
        c = struct.pack('>I', len(data)) + tag + data
        return c + struct.pack('>I', zlib.crc32(tag + data) & 0xFFFFFFFF)

    png = (
        b'\x89PNG\r\n\x1a\n'
        + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 2, 0, 0, 0))
        + chunk(b'IDAT', zlib.compress(raw, 9))
        + chunk(b'IEND', b'')
    )
    path.write_bytes(png)
    print(f'{path.name}  {size}x{size}  {len(png):,} bytes')


for size, maskable, name in [
    (192, False, 'icon-192.png'),
    (512, False, 'icon-512.png'),
    (512, True, 'icon-maskable-512.png'),
]:
    write_png(HERE / name, size, render(size, maskable=maskable))
