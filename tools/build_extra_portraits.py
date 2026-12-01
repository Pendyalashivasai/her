import os, json, math
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import numpy as np

SCRATCH_DIR = r'C:/Users/Mps/.gemini/antigravity/brain/6762db14-7b4a-4439-bb42-4916a9eaf850/scratch'
RAMP = " .,:;-~=+*!?#%@08&$"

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


def build_portrait(cfg):
    img_path = cfg['img_path']
    out_js = cfg['out_js']
    cols, rows = cfg['cols'], cfg['rows']
    rgb_img = Image.open(img_path).convert('RGB')
    w, h = rgb_img.size
    cw, ch = w / cols, h / rows

    gray_img = rgb_img.convert('L')
    smooth = gray_img.filter(ImageFilter.GaussianBlur(radius=1.3))
    rgb_arr = np.array(rgb_img, dtype=float)
    raw_arr = np.array(gray_img, dtype=float)
    sm_arr = np.array(smooth, dtype=float)

    cells = []
    prev = Image.new('RGB', (int(w * 0.75), int(h * 0.75)), (0, 0, 0))
    pdraw = ImageDraw.Draw(prev)
    try:
        font = ImageFont.truetype('C:/Windows/Fonts/consola.ttf', max(6, int(prev.height / rows * 1.08)))
    except Exception:
        font = ImageFont.load_default()
    sx_p, sy_p = prev.width / cols, prev.height / rows

    region_counts = {1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0}

    for r in range(rows):
        y0, y1 = int(r * ch), max(int(r * ch) + 1, int((r + 1) * ch))
        cy = (r + 0.5) * ch
        for c in range(cols):
            x0, x1 = int(c * cw), max(int(c * cw) + 1, int((c + 1) * cw))
            cx = (c + 0.5) * cw

            if not point_in_poly(cx, cy, cfg['subject_poly']):
                continue

            d_edge = dist_to_poly_edges(cx, cy, cfg['subject_poly'])
            patch_rgb = rgb_arr[y0:y1, x0:x1]
            mr, mg, mb = patch_rgb[..., 0].mean(), patch_rgb[..., 1].mean(), patch_rgb[..., 2].mean()

            # Suppress background halo right along silhouette boundary
            if cfg.get('wall_bg') and d_edge < 22.0 and mr > 158 and mg > 155 and mb > 100 and abs(mr - mg) < 25:
                continue
            if cfg.get('yellow_bg') and cy < 680 and d_edge < 24.0 and mr > 165 and mg > 120 and mb < 130:
                continue

            val_sm = sm_arr[y0:y1, x0:x1].mean()
            val_raw = raw_arr[y0:y1, x0:x1].mean()
            val_p90 = np.percentile(raw_arr[y0:y1, x0:x1], 90)
            raw_v = 0.45 * val_sm + 0.40 * val_raw + 0.15 * val_p90

            el = eye_local_coords(cx, cy, cfg['eye_l'])
            er = eye_local_coords(cx, cy, cfg['eye_r'])
            bd = ((cx - cfg['bindi']['cx']) / cfg['bindi']['rx']) ** 2 + ((cy - cfg['bindi']['cy']) / cfg['bindi']['ry']) ** 2

            extra = {}
            if el is not None:
                region = R_EYE_L
                extra = {'u': round(el[0], 3), 'v': round(el[1], 3)}
            elif er is not None:
                region = R_EYE_R
                extra = {'u': round(er[0], 3), 'v': round(er[1], 3)}
            elif bd <= 1.0:
                region = R_BINDI
            elif any(point_in_poly(cx, cy, hp) for hp in cfg['hand_polys']):
                region = R_HAND
            elif point_in_poly(cx, cy, cfg['face_poly']):
                region = R_FACE
            elif any(point_in_poly(cx, cy, hp) for hp in cfg['hair_polys']):
                region = R_HAIR
            else:
                region = R_BODY

            if region == R_HAIR:
                v = max(0.0, (raw_v - 14.0) * 1.38)
                v = min(255.0, (v / 255.0) ** 0.85 * 255.0) if v > 0 else 0.0
                threshold = 12.0
            elif region in (R_EYE_L, R_EYE_R):
                v = min(255.0, max(0.0, (raw_v - 10.0) * 1.32))
                threshold = -1.0
            elif region == R_BINDI:
                v = min(255.0, max(0.0, raw_v * 1.05))
                threshold = 8.0
            elif region in (R_FACE, R_HAND):
                face_gain = cfg.get('face_gain', 1.24)
                v = min(255.0, max(0.0, (raw_v - 12.0) * face_gain))
                threshold = 10.0
            else:
                body_sub = cfg.get('body_sub', 14.0)
                body_gain = cfg.get('body_gain', 1.18)
                v = max(0.0, (raw_v - body_sub) * body_gain)
                v = min(255.0, (v / 255.0) ** 0.92 * 255.0) if v > 0 else 0.0
                threshold = 12.0

            if v < threshold:
                continue

            hw, hs, hz = 0.0, 0, 0
            if region == R_HAIR:
                d_face = dist_to_poly_edges(cx, cy, cfg['face_poly'])
                w_dist = min(1.0, d_face / (w * 0.14))
                w_vert = min(1.0, max(0.0, (cy - cfg['hair_top_y']) / (h * 0.35)))
                hw = max(0.08, min(1.0, 0.25 * w_dist + 0.75 * (w_dist ** 0.65) * (0.35 + 0.65 * w_vert)))
                if cy < cfg['hair_crown_y']:
                    hz = 0
                    hs = int(cx / (w * 0.04)) % 8
                elif cx < cfg['face_cx']:
                    hz = 1
                    hs = int((cx + math.sin(cy * 0.012) * 18.0) / (w * 0.04)) % 10
                else:
                    hz = 2
                    hs = (8 + int((cx + math.sin(cy * 0.012) * 18.0) / (w * 0.04))) % 14
                extra['edge'] = 1 if dist_to_poly_edges(cx, cy, cfg['subject_poly']) < 12.0 else 0

            idx = 0 if v < 10 else min(len(RAMP) - 1, max(1, int((v / 255.0) ** 0.90 * (len(RAMP) - 1))))
            lum = int(min(255, 0 if v < 10 else (48 + v * 0.82)))

            if region in (R_EYE_L, R_EYE_R):
                u_int = int(round(extra['u'] * 100))
                v_int = int(round(extra['v'] * 100))
            else:
                u_int = extra.get('edge', 0)
                v_int = 0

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

    prev.save(os.path.join(SCRATCH_DIR, cfg['preview_name']))

    payload = {
        'title': cfg['title'],
        'cols': cols,
        'rows': rows,
        'srcW': w,
        'srcH': h,
        'ramp': RAMP,
        'faceCenter': [cfg['face_cx'] / w, cfg['face_cy'] / h],
        'eyes': {
            'left': {'cx': cfg['eye_l']['cx'] / w, 'cy': cfg['eye_l']['cy'] / h, 'rx': cfg['eye_l']['rx'] / w, 'ry': cfg['eye_l']['ry'] / h},
            'right': {'cx': cfg['eye_r']['cx'] / w, 'cy': cfg['eye_r']['cy'] / h, 'rx': cfg['eye_r']['rx'] / w, 'ry': cfg['eye_r']['ry'] / h},
        },
        'cells': cells
    }

    with open(out_js, 'w') as f:
        f.write(f'// Auto-generated from {os.path.basename(img_path)} ({cols}x{rows} grid)\n')
        f.write('window.PORTRAITS = window.PORTRAITS || [];\n')
        f.write('window.PORTRAITS.push(')
        json.dump(payload, f, separators=(',', ':'))
        f.write(');\n')

    print(cfg['title'], '-> cells:', len(cells), 'regions:', region_counts, 'size KB:', round(os.path.getsize(out_js) / 1024, 1))


HER2_CFG = {
    'title': 'Portrait 2 (Diyas)',
    'wall_bg': True,
    'face_gain': 1.40,
    'body_sub': 14.0,
    'body_gain': 1.22,
    'img_path': r'D:/s19/me/ascii/her2.jpeg',
    'out_js': r'D:/s19/me/ascii/portrait-data-2.js',
    'preview_name': 'her2_ascii_preview.png',
    'cols': 184,
    'rows': 170,
    'face_cx': 610.0,
    'face_cy': 465.0,
    'hair_top_y': 190.0,
    'hair_crown_y': 380.0,
    'eye_l': {'cx': 532.5, 'cy': 446.0, 'rx': 32.5, 'ry': 16.0, 'tilt': -0.10},
    'eye_r': {'cx': 640.0, 'cy': 433.0, 'rx': 32.0, 'ry': 16.0, 'tilt': -0.12},
    'bindi': {'cx': 567.0, 'cy': 398.0, 'rx': 8.0, 'ry': 12.0},
    'subject_poly': [
        (435, 340), (465, 250), (530, 195), (630, 185), (745, 210), (805, 275),
        (825, 370), (815, 560), (900, 710), (968, 760), (968, 1308), (110, 1308),
        (45, 1140), (0, 1090), (0, 1005), (35, 945), (105, 915), (175, 975),
        (295, 985), (305, 845), (335, 760), (395, 695), (495, 690), (515, 600),
        (485, 535), (465, 480), (435, 420)
    ],
    'face_poly': [
        (485, 360), (540, 325), (620, 325), (710, 345), (775, 405), (810, 445),
        (805, 510), (770, 560), (725, 610), (650, 635), (565, 635), (515, 590),
        (490, 520), (478, 430)
    ],
    'hair_polys': [
        [
            (435, 340), (465, 250), (530, 195), (630, 185), (745, 210), (805, 275),
            (825, 370), (775, 405), (710, 345), (620, 325), (540, 325), (485, 360),
            (475, 450), (465, 510), (435, 420)
        ],
        [
            (515, 585), (595, 625), (585, 760), (545, 920), (505, 1100), (485, 1308),
            (395, 1308), (405, 1100), (425, 920), (455, 760), (495, 620)
        ]
    ],
    'hand_polys': [
        [
            (0, 1020), (35, 945), (105, 915), (175, 975), (195, 1040), (140, 1080),
            (175, 1150), (290, 1308), (110, 1308), (45, 1140), (0, 1090)
        ],
        [
            (625, 1005), (705, 995), (775, 1030), (875, 1095), (968, 1210), (968, 1308),
            (850, 1308), (745, 1175), (665, 1140), (545, 1140), (435, 1135), (435, 1100),
            (625, 1055)
        ]
    ],
}

HER3_CFG = {
    'title': 'Portrait 3 (Haldi)',
    'yellow_bg': True,
    'face_gain': 1.34,
    'body_sub': 42.0,
    'body_gain': 0.96,
    'img_path': r'D:/s19/me/ascii/her3.jpeg',
    'out_js': r'D:/s19/me/ascii/portrait-data-3.js',
    'preview_name': 'her3_ascii_preview.png',
    'cols': 168,
    'rows': 205,
    'face_cx': 490.0,
    'face_cy': 480.0,
    'hair_top_y': 170.0,
    'hair_crown_y': 375.0,
    'eye_l': {'cx': 449.0, 'cy': 446.0, 'rx': 33.0, 'ry': 14.0, 'tilt': 0.08},
    'eye_r': {'cx': 572.5, 'cy': 466.0, 'rx': 32.5, 'ry': 14.0, 'tilt': 0.08},
    'bindi': {'cx': 520.0, 'cy': 416.0, 'rx': 7.0, 'ry': 7.0},
    'subject_poly': [
        (280, 380), (295, 275), (350, 195), (440, 170), (545, 185), (625, 240),
        (655, 330), (685, 410), (725, 520), (755, 615), (730, 675), (785, 760),
        (835, 910), (900, 1140), (900, 1600), (0, 1600), (0, 1360), (60, 1210),
        (105, 1050), (125, 860), (105, 825), (155, 735), (215, 670), (165, 625),
        (235, 605), (265, 520), (275, 430)
    ],
    'face_poly': [
        (350, 370), (400, 325), (485, 310), (575, 325), (620, 370), (620, 440),
        (605, 505), (565, 575), (515, 615), (445, 625), (385, 585), (348, 510),
        (336, 440)
    ],
    'hair_polys': [
        [
            (280, 380), (295, 275), (350, 195), (440, 170), (545, 185), (625, 240),
            (655, 330), (620, 370), (575, 325), (485, 310), (400, 325), (350, 370),
            (320, 430), (285, 420)
        ],
        [
            (620, 340), (665, 360), (705, 470), (745, 570), (735, 645), (665, 635),
            (610, 585), (585, 540), (615, 460)
        ],
        [
            (275, 420), (330, 430), (335, 560), (315, 615), (255, 615), (265, 520)
        ]
    ],
    'hand_polys': [
        [
            (140, 880), (225, 920), (195, 1080), (135, 1260), (95, 1370), (25, 1345),
            (75, 1180), (115, 1020)
        ],
        [
            (720, 1010), (795, 1010), (855, 1180), (900, 1330), (855, 1390),
            (775, 1230), (725, 1090)
        ]
    ],
}

HER4_CFG = {
    'title': 'Portrait 4 (Close-up)',
    'img_path': r'C:/Users/Mps/.gemini/antigravity/brain/6762db14-7b4a-4439-bb42-4916a9eaf850/.user_uploaded/media_1796141970427_1108387e.png',
    'out_js': r'D:/s19/me/ascii/portrait-data-4.js',
    'preview_name': 'her4_ascii_preview.png',
    'cols': 184,
    'rows': 162,
    'face_cx': 320.0,
    'face_cy': 295.0,
    'hair_top_y': 75.0,
    'hair_crown_y': 240.0,
    'face_gain': 1.25,
    'body_sub': 10.0,
    'body_gain': 1.52,
    'eye_l': {'cx': 258.0, 'cy': 291.0, 'rx': 28.0, 'ry': 17.0, 'tilt': -0.22},
    'eye_r': {'cx': 352.0, 'cy': 250.0, 'rx': 32.0, 'ry': 18.0, 'tilt': -0.24},
    'bindi': {'cx': 262.0, 'cy': 240.0, 'rx': 8.5, 'ry': 8.5},
    'subject_poly': [
        (100, 235), (120, 140), (195, 85), (300, 70), (405, 95), (475, 155),
        (505, 235), (555, 285), (645, 315), (725, 355), (750, 420), (750, 935),
        (305, 935), (315, 835), (225, 805), (145, 765), (105, 710), (26, 685),
        (26, 560), (75, 410), (80, 330), (85, 265)
    ],
    'face_poly': [
        (195, 220), (235, 175), (310, 165), (385, 170), (435, 195), (465, 235),
        (465, 290), (435, 345), (395, 405), (355, 425), (305, 405), (255, 370),
        (210, 325), (195, 275)
    ],
    'hair_polys': [
        [
            (100, 235), (120, 140), (195, 85), (300, 70), (405, 95), (475, 155),
            (490, 230), (445, 200), (385, 170), (310, 165), (235, 175), (195, 220),
            (160, 245)
        ],
        [
            (185, 325), (245, 355), (315, 405), (370, 460), (365, 610), (345, 745),
            (310, 815), (225, 805), (145, 765), (125, 650), (140, 490), (165, 385)
        ]
    ],
    'hand_polys': [
        [
            (85, 265), (135, 240), (190, 260), (215, 305), (200, 345), (165, 385),
            (130, 480), (110, 620), (105, 710), (35, 690), (45, 560), (75, 410),
            (80, 330)
        ]
    ],
}

HER5_CFG = {
    'title': 'Portrait 5 (Teal)',
    'img_path': r'C:/Users/Mps/.gemini/antigravity/brain/6762db14-7b4a-4439-bb42-4916a9eaf850/.user_uploaded/media_1796142381737_fccc6369.jpg',
    'out_js': r'D:/s19/me/ascii/portrait-data-5.js',
    'preview_name': 'her5_ascii_preview.png',
    'cols': 160,
    'rows': 195,
    'face_cx': 335.0,
    'face_cy': 260.0,
    'hair_top_y': 25.0,
    'hair_crown_y': 190.0,
    'face_gain': 1.28,
    'body_sub': 14.0,
    'body_gain': 1.25,
    'eye_l': {'cx': 264.5, 'cy': 214.0, 'rx': 20.5, 'ry': 12.0, 'tilt': 0.22},
    'eye_r': {'cx': 347.5, 'cy': 241.0, 'rx': 27.5, 'ry': 13.0, 'tilt': 0.20},
    'bindi': {'cx': 301.0, 'cy': 194.0, 'rx': 6.0, 'ry': 6.0},
    'subject_poly': [
        (235, 165), (248, 95), (295, 45), (365, 25), (445, 32), (510, 70),
        (548, 130), (562, 195), (576, 350), (576, 1024), (0, 1024), (0, 950),
        (40, 810), (40, 650), (65, 585), (145, 510), (205, 455), (245, 440),
        (275, 420), (235, 395), (218, 345), (212, 285), (222, 220)
    ],
    'face_poly': [
        (242, 160), (265, 115), (320, 95), (385, 108), (430, 145), (455, 200),
        (495, 255), (512, 295), (485, 345), (435, 385), (365, 415), (275, 420),
        (235, 395), (218, 345), (212, 285), (222, 220)
    ],
    'hair_polys': [
        [
            (235, 165), (248, 95), (295, 45), (365, 25), (445, 32), (510, 70),
            (548, 130), (562, 195), (495, 255), (455, 200), (430, 145), (385, 108),
            (320, 95), (265, 115)
        ],
        [
            (495, 255), (562, 195), (576, 350), (576, 1024), (465, 1024), (445, 850),
            (435, 680), (425, 510), (435, 385), (485, 345), (512, 295)
        ]
    ],
    'hand_polys': [],
}

if __name__ == '__main__':
    os.makedirs(SCRATCH_DIR, exist_ok=True)
    build_portrait(HER2_CFG)
    build_portrait(HER3_CFG)
    build_portrait(HER4_CFG)
    build_portrait(HER5_CFG)
