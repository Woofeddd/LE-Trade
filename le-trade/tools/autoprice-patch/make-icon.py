# Draws LE.trade's Autoprice icon (the favicon's gold diamond with "LE") as the game's item art format: an 80x80
# R8G8B8A8 DDS (DX10 header, DXGI 28) with 7 mipmaps, like the stock Art/2DItems/Currency/InfusedEngineersOrb.dds it
# replaces. Usage: python make-icon.py <out.dds> [preview.png]
import struct, sys
from PIL import Image, ImageDraw

SIZE, SS = 80, 4
S = SIZE * SS
im = Image.new('RGBA', (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(im)
c, r = S / 2, S * 0.46
diamond = [(c, c - r), (c + r, c), (c, c + r), (c - r, c)]
d.polygon(diamond, fill=(26, 18, 8, 235))
d.line(diamond + [diamond[0]], fill=(200, 166, 90, 255), width=int(S * 0.055), joint='curve')
# "LE" as strokes on the favicon's 32-unit grid: L = 11,10 -> 11,22 -> 16,22; E = 18,10..23 / 18,16..22 / 18,22..23
u, w = S / 32, int(S * 0.07)
gold = (233, 207, 159, 255)
for seg in ([(11, 10), (11, 22), (16, 22)], [(18, 10), (18, 22)], [(18, 10), (23, 10)], [(18, 16), (22, 16)], [(18, 22), (23, 22)]):
    d.line([(x * u, y * u) for x, y in seg], fill=gold, width=w, joint='curve')
icon = im.resize((SIZE, SIZE), Image.LANCZOS)

mips, m = [], icon
while True:
    mips.append(m.tobytes())
    if m.size == (1, 1): break
    m = m.resize((max(1, m.size[0] // 2), max(1, m.size[1] // 2)), Image.LANCZOS)
assert len(mips) == 7

# DDS_HEADER as the stock file has it: CAPS|HEIGHT|WIDTH|PIXELFORMAT|MIPMAPCOUNT (0x21007), pitch 0, depth 1, FOURCC "DX10".
header = struct.pack('<4sIIIIIII44x', b'DDS ', 124, 0x21007, SIZE, SIZE, 0, 1, len(mips))
header += struct.pack('<II4s20x', 32, 0x4, b'DX10')
header += struct.pack('<IIIII', 0x1000 | 0x400000 | 0x8, 0, 0, 0, 0)       # caps: TEXTURE|MIPMAP|COMPLEX
header += struct.pack('<IIIII', 28, 3, 0, 1, 0)                            # DXGI R8G8B8A8_UNORM, 2D, 1 array slice
data = header + b''.join(mips)
assert len(header) == 148 and len(data) == 34268, len(data)
open(sys.argv[1], 'wb').write(data)
if len(sys.argv) > 2: icon.resize((240, 240), Image.NEAREST).save(sys.argv[2])
print(f'{sys.argv[1]}: {len(data)} bytes')
