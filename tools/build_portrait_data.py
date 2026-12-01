import os, json, math
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import numpy as np

IMG_PATH = r'D:/s19/me/ascii/her.jpeg'
SCRATCH_DIR = r'C:/Users/Mps/.gemini/antigravity/brain/6762db14-7b4a-4439-bb42-4916a9eaf850/scratch'
OUT_JS = r'D:/s19/me/ascii/portrait-data.js'

COLS = 154
ROWS = 230
W, H = 462, 1024
CW = W / COLS
CH = H / ROWS

# Region IDs
R_HAIR = 1
R_FACE = 2
R_EYE_L = 3
R_EYE_R = 4
R_BINDI = 5
R_HAND = 6
R_BODY = 7


def point_in_poly(x, y, poly):
    inside = False
    n = len(poly)
    j = n - 1
    for i in range(n):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if ((yi > y) != (yj > y)) and (x < (xj - xi) * (y - yi) / (yj - yi + 1e-9) + xi):
            inside = not inside
        j = i
    return inside


def dist_to_poly_edges(x, y, poly):
    min_d = 1e9
    n = len(poly)
    for i in range(n):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % n]
        dx, dy = x2 - x1, y2 - y1
        l2 = dx * dx + dy * dy
        if l2 < 1e-9:
            d = math.hypot(x - x1, y - y1)
        else:
            t = max(0.0, min(1.0, ((x - x1) * dx + (y - y1) * dy) / l2))
            d = math.hypot(x - (x1 + t * dx), y - (y1 + t * dy))
        if d < min_d:
            min_d = d
    return min_d


# Outer subject silhouette to exclude background foliage, grass & fairy lights
SUBJECT_POLY = [
    (68, 232), (98, 220), (130, 224), (156, 248), (170, 276),
    (200, 300), (242, 345), (278, 342), (315, 355), (348, 392),
    (382, 438), (425, 505), (462, 575), (462, 1024), (150, 1024),
    (130, 1005), (105, 978), (68, 938), (22, 875), (0, 845),
    (0, 560), (65, 560), (88, 560), (74, 520), (64, 488),
    (82, 452), (55, 432), (50, 395), (54, 355), (36, 315),
    (34, 275), (48, 250)
]

FACE_POLY = [
    (54, 290), (62, 268), (85, 254), (114, 248), (138, 256),
    (154, 272), (168, 274), (173, 290), (166, 305), (166, 338),
    (156, 362), (140, 380), (118, 386), (92, 382), (72, 366),
    (62, 342), (56, 314)
]

HAIR_CASCADE_POLY = [
    (158, 290), (195, 305), (235, 360), (285, 440), (345, 535),
    (410, 630), (462, 710), (462, 765), (400, 710), (330, 625),
    (265, 530), (215, 435), (175, 365), (155, 325)
]

HAIR_CROWN_POLY = [
    (28, 270), (46, 232), (82, 214), (118, 214), (146, 228),
    (166, 256), (178, 275), (168, 295), (145, 265), (110, 252),
    (65, 265), (54, 310), (66, 370), (105, 390), (92, 430),
    (55, 432), (50, 395), (54, 355), (36, 315)
]

HAND_POLY = [
    (100, 508), (132, 504), (165, 535), (210, 595), (265, 665),
    (328, 728), (375, 745), (410, 725), (435, 725), (460, 760),
    (462, 825), (415, 832), (355, 808), (315, 768), (240, 705),
    (172, 635), (125, 565), (96, 520)
]

# Eye definitions (almond apertures) from face_grid.png (462x1024)
EYE_L = {'cx': 78.0, 'cy': 318.5, 'rx': 11.0, 'ry': 6.0, 'tilt': -0.34}
EYE_R = {'cx': 120.0, 'cy': 302.5, 'rx': 12.5, 'ry': 6.0, 'tilt': -0.36}

# Bindi
BINDI = {'cx': 86.0, 'cy': 302.0, 'rx': 3.0, 'ry': 3.0}


def eye_local_coords(x, y, eye):
    dx = x - eye['cx']
    dy = y - eye['cy']
    ct, st = math.cos(eye['tilt']), math.sin(eye['tilt'])
    rx_p = dx * ct + dy * st
    ry_p = -dx * st + dy * ct
    u = rx_p / eye['rx']
    v = ry_p / eye['ry']
    if abs(u) >= 1.0:
        return None
    max_v = (1.0 - u * u) ** 0.70
    if abs(v) <= max_v:
        return (u, v / (max_v + 1e-6), max_v)
    return None


rgb_img = Image.open(IMG_PATH).convert('RGB')
gray_img = rgb_img.convert('L')
smooth = gray_img.filter(ImageFilter.GaussianBlur(radius=1.1))

rgb_arr = np.array(rgb_img, dtype=float)
raw_arr = np.array(gray_img, dtype=float)
sm_arr = np.array(smooth, dtype=float)

RAMP = " .,:;-~=+*!?#%@08&$"

cells = []
mask_img = rgb_img.copy()
mdraw = ImageDraw.Draw(mask_img)

prev = Image.new('RGB', (693, 1536), (0, 0, 0))
pdraw = ImageDraw.Draw(prev)
try:
    font = ImageFont.truetype('C:/Windows/Fonts/consola.ttf', int(1536 / ROWS * 1.08))
except Exception:
    font = ImageFont.load_default()
sx_p, sy_p = 693 / COLS, 1536 / ROWS

region_counts = {1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0}

for r in range(ROWS):
    y0, y1 = int(r * CH), max(int(r * CH) + 1, int((r + 1) * CH))
    cy = (r + 0.5) * CH
    for c in range(COLS):
        x0, x1 = int(c * CW), max(int(c * CW) + 1, int((c + 1) * CW))
        cx = (c + 0.5) * CW

        # Exclude everything outside the subject silhouette
        if not point_in_poly(cx, cy, SUBJECT_POLY):
            continue

        # Suppress green foliage & bright white fairy-light wires on hair/background
        patch_rgb = rgb_arr[y0:y1, x0:x1]
        mr, mg, mb = patch_rgb[..., 0].mean(), patch_rgb[..., 1].mean(), patch_rgb[..., 2].mean()
        in_face = point_in_poly(cx, cy, FACE_POLY)
        in_hand = point_in_poly(cx, cy, HAND_POLY)
        if not in_face and not in_hand:
            if mg > mr + 4.0 and mg > mb + 4.0:
                continue
            # Remove bright white/grey fairy-light wires behind crown/upper hair
            if cy < 290 and mr > 95 and mg > 95 and mb > 85 and (max(mr, mg, mb) - min(mr, mg, mb)) < 36:
                continue

        val_sm = sm_arr[y0:y1, x0:x1].mean()
        val_raw = raw_arr[y0:y1, x0:x1].mean()
        val_p90 = np.percentile(raw_arr[y0:y1, x0:x1], 90)
        raw_v = 0.45 * val_sm + 0.40 * val_raw + 0.15 * val_p90

        el = eye_local_coords(cx, cy, EYE_L)
        er = eye_local_coords(cx, cy, EYE_R)
        bd = ((cx - BINDI['cx']) / BINDI['rx']) ** 2 + ((cy - BINDI['cy']) / BINDI['ry']) ** 2

        extra = {}
        if el is not None:
            region = R_EYE_L
            extra = {'u': round(el[0], 3), 'v': round(el[1], 3), 'mv': round(el[2], 3)}
        elif er is not None:
            region = R_EYE_R
            extra = {'u': round(er[0], 3), 'v': round(er[1], 3), 'mv': round(er[2], 3)}
        elif bd <= 1.0:
            region = R_BINDI
        elif point_in_poly(cx, cy, HAND_POLY):
            region = R_HAND
        elif point_in_poly(cx, cy, FACE_POLY):
            region = R_FACE
        elif point_in_poly(cx, cy, HAIR_CASCADE_POLY) or point_in_poly(cx, cy, HAIR_CROWN_POLY):
            region = R_HAIR
        else:
            region = R_BODY

        # Region-specific tone shaping (so dark hair & rich saree folds read crisply in ASCII)
        if region == R_HAIR:
            v = max(0.0, (raw_v - 22.0) * 1.28)
            v = min(255.0, (v / 255.0) ** 0.86 * 255.0) if v > 0 else 0.0
            threshold = 14.0
        elif region in (R_EYE_L, R_EYE_R):
            v = min(255.0, max(0.0, (raw_v - 15.0) * 1.18))
            threshold = -1.0
        elif region == R_BINDI:
            v = min(255.0, max(0.0, raw_v * 1.05))
            threshold = 10.0
        elif region in (R_FACE, R_HAND):
            v = min(255.0, max(0.0, (raw_v - 22.0) * 1.15))
            threshold = 10.0
        else:
            # Saree & embroidered blouse: boost contrast so embroidery & pleats shine
            v = max(0.0, (raw_v - 14.0) * 1.38)
            v = min(255.0, (v / 255.0) ** 0.90 * 255.0) if v > 0 else 0.0
            threshold = 12.0

        if v < threshold:
            continue

        hw = 0.0
        hs = 0
        hz = 0
        if region == R_HAIR:
            d_face = dist_to_poly_edges(cx, cy, FACE_POLY)
            w_dist = min(1.0, d_face / 65.0)
            w_vert = min(1.0, max(0.0, (cy - 220.0) / 380.0))
            hw = max(0.08, min(1.0, 0.25 * w_dist + 0.75 * (w_dist ** 0.65) * (0.35 + 0.65 * w_vert)))
            if cy > 500:
                hw = min(1.0, hw * 1.18)

            if cy < 290:
                hz = 0  # Crown
                hs = int((cx - 30) / 18) % 8
            elif cx < 130:
                hz = 1  # Left behind-ear strands
                hs = int((cx - 25) / 16) % 8
            else:
                hz = 2  # Long sweeping right-side cascade
                wave_shift = math.sin(cy * 0.015) * 14.0
                hs = (8 + int(((cx - 150) + wave_shift) / 16.0)) % 14

            outer_c = max(0, c - 2) if cx < 120 else min(COLS - 1, c + 2)
            ox = (outer_c + 0.5) * CW
            is_edge = 1 if not point_in_poly(ox, cy, SUBJECT_POLY) or dist_to_poly_edges(cx, cy, HAIR_CASCADE_POLY) < 6.0 else 0
            extra['edge'] = is_edge

        idx = 0 if v < 10 else min(len(RAMP) - 1, max(1, int((v / 255.0) ** 0.90 * (len(RAMP) - 1))))
        lum = int(min(255, 0 if v < 10 else (48 + v * 0.82)))

        if region in (R_EYE_L, R_EYE_R):
            u_int = int(round(extra['u'] * 100))
            v_int = int(round(extra['v'] * 100))
        else:
            u_int = extra.get('edge', 0)
            v_int = 0

        # Color (packed 24-bit RGB, slightly boosted saturation so colors pop on #000000)
        cr = int(min(255, max(0, mr)))
        cg = int(min(255, max(0, mg)))
        cb = int(min(255, max(0, mb)))
        rgb_int = (cr << 16) | (cg << 8) | cb

        cells.append([c, r, idx, lum, region, int(round(hw * 100)), hs, hz, u_int, v_int, rgb_int])
        region_counts[region] += 1

        if idx > 0:
            scale_c = lum / max(1.0, max(cr, cg, cb))
            pr = int(min(255, cr * scale_c))
            pg = int(min(255, cg * scale_c))
            pb = int(min(255, cb * scale_c))
            pdraw.text((c * sx_p, r * sy_p), RAMP[idx], fill=(pr, pg, pb), font=font)

        colors = {
            R_HAIR: (40, 140, 255) if hz == 2 else (0, 220, 220),
            R_FACE: (255, 200, 80),
            R_EYE_L: (80, 255, 110),
            R_EYE_R: (80, 255, 110),
            R_BINDI: (255, 40, 80),
            R_HAND: (230, 110, 255),
            R_BODY: (170, 170, 170),
        }
        if idx > 0 or region in (R_EYE_L, R_EYE_R):
            mdraw.rectangle([x0, y0, x0 + 2, y0 + 3], fill=colors[region])

os.makedirs(SCRATCH_DIR, exist_ok=True)
prev.save(os.path.join(SCRATCH_DIR, 'ascii_preview_tuned.png'))
mask_img.save(os.path.join(SCRATCH_DIR, 'mask_preview.png'))

payload = {
    'cols': COLS,
    'rows': ROWS,
    'srcW': W,
    'srcH': H,
    'ramp': RAMP,
    'faceCenter': [112 / W, 326 / H],
    'eyes': {
        'left': {'cx': EYE_L['cx'] / W, 'cy': EYE_L['cy'] / H, 'rx': EYE_L['rx'] / W, 'ry': EYE_L['ry'] / H},
        'right': {'cx': EYE_R['cx'] / W, 'cy': EYE_R['cy'] / H, 'rx': EYE_R['rx'] / W, 'ry': EYE_R['ry'] / H},
    },
    'cells': cells
}

with open(OUT_JS, 'w') as f:
    f.write('// Auto-generated from portrait (154x230 grid)\n')
    f.write('window.PORTRAIT_DATA = ')
    json.dump(payload, f, separators=(',', ':'))
    f.write(';\n')
    f.write('window.PORTRAITS = window.PORTRAITS || [];\n')
    f.write('window.PORTRAITS.push(window.PORTRAIT_DATA);\n')

print('Total cells exported:', len(cells))
print('Region breakdown:', region_counts)
print('JS size (KB):', round(os.path.getsize(OUT_JS) / 1024, 1))
