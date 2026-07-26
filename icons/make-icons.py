#!/usr/bin/env python3
"""Draw the app icon: a purple carrot on a plate with a fork in it.

Authored as a 32x32 pixel grid and scaled up with nearest-neighbour, so the
result is genuine pixel art rather than a smooth illustration shrunk down.
32 divides evenly into both 192 and 512 (6x and 16x), so every source pixel
lands on a whole number of output pixels and no edge ever goes soft.

No third-party libraries — writes the PNGs by hand with zlib and struct.
"""
import struct
import zlib
from pathlib import Path

HERE = Path(__file__).parent
W = H = 32

# A deliberately small palette, in the spirit of the era.
PALETTE = {
    '.': (0x1d, 0x24, 0x18),   # background, deep green-black
    'k': (0x10, 0x14, 0x0c),   # outline
    'p': (0xf4, 0xee, 0xd3),   # plate
    's': (0xc2, 0xba, 0x99),   # plate shading
    'h': (0xb9, 0x7e, 0xdc),   # carrot highlight
    'c': (0x8a, 0x45, 0xb5),   # carrot body
    'd': (0x5c, 0x27, 0x80),   # carrot shadow
    'l': (0x7e, 0xc8, 0x50),   # leaf light
    'g': (0x3a, 0x7d, 0x44),   # leaf dark
    'f': (0xe8, 0xe8, 0xdc),   # fork
    'm': (0x93, 0x96, 0x88),   # fork shading
}

grid = [['.'] * W for _ in range(H)]


def px(x, y, c):
    if 0 <= x < W and 0 <= y < H:
        grid[y][x] = c


def run(y, x0, x1, c):
    for x in range(x0, x1 + 1):
        px(x, y, c)


def vrun(x, y0, y1, c):
    for y in range(y0, y1 + 1):
        px(x, y, c)


def band(rows, c, outline=None):
    """Draw {y: (x0, x1)} spans, optionally ringed by an outline colour first."""
    if outline:
        for y, (x0, x1) in rows.items():
            run(y - 1, x0, x1, outline)
            run(y + 1, x0, x1, outline)
            run(y, x0 - 1, x1 + 1, outline)
    for y, (x0, x1) in rows.items():
        run(y, x0, x1, c)


def vband(cols, c, outline=None):
    """Same, but as {x: (y0, y1)} column spans.

    A carrot lying on its side is far easier to shape this way: the taper is
    just the spans narrowing as x increases, which keeps the outline smooth
    instead of leaving one-pixel spikes at the tip.
    """
    if outline:
        for x, (y0, y1) in cols.items():
            vrun(x - 1, y0, y1, outline)
            vrun(x + 1, y0, y1, outline)
            vrun(x, y0 - 1, y1 + 1, outline)
    for x, (y0, y1) in cols.items():
        vrun(x, y0, y1, c)


# ── plate ────────────────────────────────────────────────────────────────────
# A shallow, wide ellipse across the bottom. Drawn first; the carrot overlaps
# its top edge so the two read as touching rather than the carrot hovering.
PLATE = {
    21: (12, 20), 22: (8, 24), 23: (5, 27), 24: (4, 28),
    25: (6, 26), 26: (10, 22),
}
band(PLATE, 'p', outline='k')
run(24, 5, 27, 's')
run(25, 8, 24, 's')
run(26, 11, 21, 's')

# ── carrot ───────────────────────────────────────────────────────────────────
# Defined by column spans so the taper is smooth: blunt at the left where the
# leaves attach, narrowing steadily to a point on the right. Fatter than life,
# because a realistically thin carrot disappears at 32 pixels.
CARROT = {}
for x in range(6, 26):
    if x <= 13:      span = (14, 21)      # blunt shoulder
    elif x <= 17:    span = (15, 20)
    elif x <= 20:    span = (16, 19)
    elif x <= 23:    span = (17, 19)
    else:            span = (18, 18)      # the point
    CARROT[x] = span
vband(CARROT, 'c', outline='k')

# Round off the blunt end so it isn't a flat wall.
for y in (14, 21):
    px(6, y, 'k')
px(6, 15, 'c'); px(6, 20, 'c')

# Light rides the top edge, shadow collects underneath.
run(14, 8, 13, 'h')
run(15, 7, 16, 'h')
run(16, 7, 12, 'h')
run(20, 11, 20, 'd')
run(21, 9, 14, 'd')
run(19, 20, 24, 'd')

# Grooves, leaning with the taper.
px(12, 17, 'd'); px(12, 18, 'd')
px(20, 18, 'd'); px(21, 18, 'd')

# ── leaves ───────────────────────────────────────────────────────────────────
# Three stems off the blunt end, each with a small blade. Starting ON the
# carrot's shoulder is what makes them read as attached rather than as a plant
# standing behind the plate.
STEMS = [
    [(7, 13), (6, 12), (5, 11), (5, 10)],
    [(9, 13), (9, 12), (8, 11), (8, 10), (8, 9)],
    [(11, 13), (12, 12), (12, 11), (13, 10)],
]
for stem in STEMS:
    for x, y in stem:
        px(x, y, 'g')
# Blades at the tips, one pixel out to each side so they read as foliage.
for x, y in ((4, 9), (5, 9), (4, 10), (7, 8), (8, 8), (9, 9), (13, 9), (14, 10), (12, 10)):
    px(x, y, 'l')
for x, y in ((6, 11), (10, 11), (13, 11)):
    px(x, y, 'l')

# ── fork ─────────────────────────────────────────────────────────────────────
# Standing in the thick middle of the carrot, clear of the leaves. Drawn last:
# the tines have to read as being IN the carrot, not behind it.
HANDLE = 16
for y in range(2, 10):
    px(HANDLE - 1, y, 'k')
    px(HANDLE, y, 'f')
    px(HANDLE + 1, y, 'm')
    px(HANDLE + 2, y, 'k')

# Head: a bar the tines hang from.
run(10, 13, 19, 'k')
run(11, 13, 19, 'k')
run(11, 14, 18, 'f')
px(18, 11, 'm')

# Three one-pixel tines with gaps, sunk a couple of rows into the flesh.
for tx in (14, 16, 18):
    for y in range(12, 17):
        px(tx, y, 'm' if tx == 18 else 'f')
    px(tx - 1, 12, 'k'); px(tx - 1, 13, 'k'); px(tx - 1, 14, 'k')
for y in (12, 13, 14):
    px(19, y, 'k')

# Where each tine enters, the flesh darkens around it.
px(14, 17, 'd'); px(16, 17, 'd'); px(18, 17, 'd')


# ── output ───────────────────────────────────────────────────────────────────

def write_png(path, size):
    scale, rem = divmod(size, W)
    assert rem == 0, f'{size} is not a whole multiple of {W}'
    raw = bytearray()
    for y in range(H):
        line = bytearray()
        for x in range(W):
            r, g_, b = PALETTE[grid[y][x]]
            line += bytes((r, g_, b)) * scale
        for _ in range(scale):
            raw += b'\x00' + line

    def chunk(tag, data):
        return (struct.pack('>I', len(data)) + tag + data
                + struct.pack('>I', zlib.crc32(tag + data) & 0xFFFFFFFF))

    png = (b'\x89PNG\r\n\x1a\n'
           + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 2, 0, 0, 0))
           + chunk(b'IDAT', zlib.compress(bytes(raw), 9))
           + chunk(b'IEND', b''))
    path.write_bytes(png)
    print(f'{path.name}  {size}x{size}  {len(png):,} bytes')


def write_svg(path):
    """One rect per horizontal run — small, and stays crisp at any size."""
    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" '
             f'shape-rendering="crispEdges" role="img" '
             f'aria-label="A purple carrot on a plate with a fork in it">']
    for y in range(H):
        x = 0
        while x < W:
            c = grid[y][x]
            run_end = x
            while run_end + 1 < W and grid[y][run_end + 1] == c:
                run_end += 1
            r, g_, b = PALETTE[c]
            parts.append(f'<rect x="{x}" y="{y}" width="{run_end - x + 1}" height="1" '
                         f'fill="#{r:02x}{g_:02x}{b:02x}"/>')
            x = run_end + 1
    parts.append('</svg>')
    svg = ''.join(parts)
    path.write_text(svg + '\n')
    print(f'{path.name}  {len(svg):,} bytes')


if __name__ == '__main__':
    write_png(HERE / 'icon-192.png', 192)
    write_png(HERE / 'icon-512.png', 512)
    # Maskable icons get cropped to a circle by Android, but this artwork is
    # already full-bleed with the subject centred well inside the safe area,
    # so the same grid serves.
    write_png(HERE / 'icon-maskable-512.png', 512)
    write_svg(HERE / 'icon.svg')

    print('\npreview:')
    shade = {'.': '  ', 'k': '██', 'p': '░░', 's': '▒▒', 'h': '••', 'c': '▓▓',
             'd': '::', 'l': '""', 'g': "''", 'f': '##', 'm': '++'}
    for row in grid:
        print(''.join(shade[c] for c in row))
