"""Plan A, fase A2: piezas de cara PROVISIONALES de la chibi y recursos del reproductor.

Parte de las capas de chibi_layers.py y del JPG original (solo lectura) y escribe:
  <salida>/assets/*.png          capas y piezas, recortadas y a media resolucion
  <salida>/avatar.manifest.json  descripcion del modelo para el reproductor
  <salida>/hoja-de-contacto.png  las expresiones, bocas, parpadeo y miniaturas

Las piezas dibujadas aqui (parpados, cejas, bocas, rubor) son provisionales:
las definitivas las sustituyen cuando lleguen. Los ojos abiertos son los
pixeles originales del borrador, con el iris repintado segun la paleta.

Uso: python chibi_pieces.py <origen.jpg> <carpeta_capas> <salida>
"""
import json
import sys
from pathlib import Path

import cv2
import numpy as np

SCALE = 0.5
PAD = 40
FACE_BOX = (1450, 1000, 2650, 1900)     # x0, y0, x1, y1 en pixeles del original
MIRROR_X = 1996.0                        # eje de simetria de la cara

BG = (0x0E, 0x11, 0x18)
LINE = (1, 1, 1)
SKIN = (0xF5, 0xE1, 0xD3)
SKIN_SHADE = (0xE6, 0xC3, 0xAD)
GAZE_MAX = (40, 16)                      # desplazamiento maximo del iris, en px del original
HAIR = (0xBB, 0xE2, 0xF2)
HAIR_SHADE = (0x7F, 0xBE, 0xDD)
IRIS = (0x9F, 0xE3, 0xFF)                # mitad inferior del iris (paleta)
IRIS_SHADE = (0x4F, 0x90, 0xC0)          # mitad superior del iris (paleta)
BLUSH = (0xF4, 0xA9, 0xB0)

FX0, FY0, FX1, FY1 = FACE_BOX
FW, FH = FX1 - FX0, FY1 - FY0
BLUSH_C = (1640, 1548)                   # centro del rubor izquierdo
MODEL_NAME = "Shiro chibi (prototipo)"
CREDITS = ("Diseno original del personaje: borrador original. "
           "Piezas de cara provisionales generadas por codigo.")


def load_pose(path):
    """Sustituye la geometria por la de otra pose (JSON con las mismas claves)."""
    g = globals()
    cfg = json.loads(Path(path).read_text(encoding="utf-8"))
    for key in ("FACE_BOX", "MIRROR_X", "LASH_OPEN", "LASH_CLOSED", "BROW", "MOUTH_C", "BLUSH_C",
                "SCALE", "PAD", "MODEL_NAME", "CREDITS", "GAZE_MAX", "CORNER_LINES"):
        if key in cfg:
            g[key] = cfg[key]
    g["FX0"], g["FY0"], g["FX1"], g["FY1"] = g["FACE_BOX"]
    g["FW"], g["FH"] = g["FX1"] - g["FX0"], g["FY1"] - g["FY0"]


# ---------- utilidades de imagen ------------------------------------------------
def read_rgb(path):
    bgr = cv2.imdecode(np.fromfile(str(path), np.uint8), cv2.IMREAD_COLOR)
    return cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB).astype(np.float32)


def read_rgba(path):
    bgra = cv2.imdecode(np.fromfile(str(path), np.uint8), cv2.IMREAD_UNCHANGED).astype(np.float32)
    return bgra[..., 2::-1].copy(), bgra[..., 3] / 255.0


def read_mask(path):
    return cv2.imdecode(np.fromfile(str(path), np.uint8), cv2.IMREAD_GRAYSCALE) > 127


def save_rgba(path, rgb, alpha):
    rgba = np.dstack([rgb[..., ::-1], alpha * 255]).clip(0, 255).astype(np.uint8)
    cv2.imencode(".png", rgba)[1].tofile(str(path))


def save_rgb(path, rgb):
    cv2.imencode(".png", rgb[..., ::-1].clip(0, 255).astype(np.uint8))[1].tofile(str(path))


def resize_rgba(rgb, alpha, size):
    """Reduce con alfa premultiplicado para no dejar flecos."""
    pm = cv2.resize(rgb * alpha[..., None], size, interpolation=cv2.INTER_AREA)
    a = cv2.resize(alpha, size, interpolation=cv2.INTER_AREA)
    out = np.divide(pm, a[..., None], out=np.zeros_like(pm), where=a[..., None] > 1e-4)
    return out, a


def over(dst_rgb, dst_a, src_rgb, src_a):
    """Compone src sobre dst (alfa directo). Devuelve (rgb, alfa)."""
    out_a = src_a + dst_a * (1 - src_a)
    num = src_rgb * src_a[..., None] + dst_rgb * (dst_a * (1 - src_a))[..., None]
    out_rgb = np.divide(num, out_a[..., None], out=np.zeros_like(num), where=out_a[..., None] > 1e-4)
    return out_rgb, out_a


class Piece:
    """Lienzo RGBA del tamano de la caja de la cara, en coordenadas del original."""

    def __init__(self):
        self.rgb = np.zeros((FH, FW, 3), np.float32)
        self.a = np.zeros((FH, FW), np.float32)

    def paint(self, mask, color, opacity=1.0):
        src = np.empty_like(self.rgb)
        src[:] = color
        self.rgb, self.a = over(self.rgb, self.a, src, mask * opacity)

    def paste(self, rgb, alpha):
        self.rgb, self.a = over(self.rgb, self.a, rgb, alpha)


# ---------- utilidades de dibujo (coordenadas del original) ----------------------
def bezier(p0, c, p2, n=240):
    t = np.linspace(0, 1, n)[:, None]
    return (1 - t) ** 2 * np.array(p0, np.float32) + 2 * (1 - t) * t * np.array(c, np.float32) + t**2 * np.array(p2, np.float32)


def through(p0, apex, p2):
    """Punto de control de una cuadratica que pasa por apex en t=0.5."""
    return (2 * apex[0] - (p0[0] + p2[0]) / 2, 2 * apex[1] - (p0[1] + p2[1]) / 2)


def mirror(pts):
    out = np.array(pts, np.float32).copy()
    out[..., 0] = 2 * MIRROR_X - out[..., 0]
    return out


def stroke_mask(pts, widths):
    """Mascara 0..1 de un trazo de ancho variable (pincel redondo)."""
    m = np.zeros((FH, FW), np.uint8)
    pts = np.asarray(pts, np.float32)
    widths = np.broadcast_to(np.asarray(widths, np.float32), (len(pts),))
    # Muestreo denso para que los circulos se solapen.
    seg = np.linalg.norm(np.diff(pts, axis=0), axis=1)
    d = np.concatenate([[0], np.cumsum(seg)])
    samples = np.arange(0, d[-1], 1.0)
    xs = np.interp(samples, d, pts[:, 0]) - FX0
    ys = np.interp(samples, d, pts[:, 1]) - FY0
    ws = np.interp(samples, d, widths)
    for x, y, wd in zip(xs, ys, ws):
        cv2.circle(m, (int(round(x * 16)), int(round(y * 16))), max(1, int(round(wd * 8))), 255, -1, cv2.LINE_AA, 4)
    return m.astype(np.float32) / 255.0


def poly_mask(pts):
    m = np.zeros((FH, FW), np.uint8)
    p = (np.asarray(pts, np.float32) - (FX0, FY0)) * 16
    cv2.fillPoly(m, [p.round().astype(np.int32)], 255, cv2.LINE_AA, 4)
    return m.astype(np.float32) / 255.0


def ellipse_mask(center, radii, blur=0.0):
    m = np.zeros((FH, FW), np.uint8)
    c = (int(round((center[0] - FX0) * 16)), int(round((center[1] - FY0) * 16)))
    cv2.ellipse(m, c, (int(radii[0] * 16), int(radii[1] * 16)), 0, 0, 360, 255, -1, cv2.LINE_AA, 4)
    m = m.astype(np.float32) / 255.0
    return cv2.GaussianBlur(m, (0, 0), blur) if blur else m


# ---------- ojos -----------------------------------------------------------------
# Linea central de la pestana superior del ojo izquierdo: abierta y cerrada.
LASH_OPEN = ((1528, 1312), (1685, 1268), (1852, 1308))     # exterior, cima, interior
LASH_CLOSED = ((1532, 1432), (1690, 1470), (1848, 1436))


def lash_curve(level, tilt=0.0, droop=0.0):
    """Linea central de la pestana. level 0 = abierta, 1 = cerrada; negativo =
    ojo mas abierto (sube el centro y las comisuras no se mueven). tilt baja la
    comisura interior (enfado) y droop la exterior (sueno)."""
    if level < 0:
        p0, ap, p2 = (np.array(a, np.float32) for a in LASH_OPEN)
        ap = ap + (0, level * (LASH_CLOSED[1][1] - LASH_OPEN[1][1]))
    else:
        p0, ap, p2 = (np.array(a, np.float32) * (1 - level) + np.array(b, np.float32) * level
                      for a, b in zip(LASH_OPEN, LASH_CLOSED))
    p2 = p2 + (0, tilt)
    p0 = p0 + (0, droop)
    ap = ap + (0, (tilt + droop) * 0.45)
    return bezier(p0, through(p0, ap, p2), p2)


def disk(r):
    return cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))


def grow(mask, r):
    return cv2.dilate(mask.astype(np.uint8), disk(r)) > 0


def nearest_fill(rgb, target, source):
    """Rellena target con el color del pixel de source mas cercano."""
    from scipy import ndimage

    if not source.any():
        return rgb
    iy, ix = ndimage.distance_transform_edt(~source, return_distances=False, return_indices=True)
    out = rgb.copy()
    out[target] = rgb[iy[target], ix[target]]
    return out


def split_eyes(orig_face, eyes_mask):
    """Separa cada ojo en sus partes para poder mover la mirada.

    Devuelve (opening, sclera, iris), mascaras en la caja de la cara:
      opening  hueco del ojo: todo lo que queda dentro del parpado
      sclera   blanco del ojo tal como esta dibujado (con su sombra gris)
      iris     iris completo, con sus brillos y su contorno fino
    """
    from scipy import ndimage

    rgb = orig_face
    mx, mn = rgb.max(axis=2), rgb.min(axis=2)
    dark = mx < 80
    skin_like = (np.linalg.norm(rgb - np.array(SKIN, np.float32), axis=2) < 30) | (
        np.linalg.norm(rgb - np.array(SKIN_SHADE, np.float32), axis=2) < 30
    )
    # Azulado = iris, incluida la franja oscura que la pestana le sombrea
    # arriba. La pestana es negro puro y no entra.
    blue = eyes_mask & (mx >= 60) & (rgb[..., 2] - rgb[..., 0] > 12)
    # El iris es la envolvente convexa de la mancha azulada mas grande de cada
    # lado: asi entran los brillos, aunque toquen el borde y no sean un hueco.
    iris = np.zeros_like(eyes_mask)
    half = int(round(MIRROR_X - FX0))
    for sl in (np.s_[:, :half], np.s_[:, half:]):
        n, labels, stats, _ = cv2.connectedComponentsWithStats(blue[sl].astype(np.uint8), connectivity=8)
        if n > 1:
            biggest = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
            pts = cv2.findNonZero((labels == biggest).astype(np.uint8))
            hull = np.zeros(labels.shape, np.uint8)
            cv2.fillConvexPoly(hull, cv2.convexHull(pts), 1)
            view = iris[sl]
            view |= hull > 0
    # Su contorno es un trazo oscuro fino pegado a el; la pestana es gruesa y no
    # entra. Lo oscuro de dentro del iris (su franja de sombra) no cuenta como
    # grueso: si contara, el tramo de contorno que la toca se quedaria en las
    # lineas, quieto, cuando el iris se mueve.
    outside = dark & ~iris
    thin_dark = outside & ~grow(cv2.morphologyEx(outside.astype(np.uint8), cv2.MORPH_OPEN, disk(5)), 3)
    iris = iris | (thin_dark & grow(iris, 6) & eyes_mask)

    sclera = eyes_mask & ~dark & ~blue & ~skin_like & ~iris & (mx > 140) & (mx - mn < 40)
    sclera = cv2.morphologyEx(sclera.astype(np.uint8), cv2.MORPH_OPEN, disk(2)) > 0

    opening = cv2.morphologyEx((sclera | iris).astype(np.uint8), cv2.MORPH_CLOSE, disk(3)) > 0
    opening = ndimage.binary_fill_holes(opening) & grow(eyes_mask, 2)
    return opening, sclera, iris


def recolor_iris(orig_face, iris):
    """Lleva el iris a la paleta: mitad superior IRIS_SHADE, inferior IRIS.

    El borrador lo pinta de otra forma (franja oscura arriba, centro claro y
    borde medio); manda la paleta. Se conservan el contorno fino y los brillos.
    """
    out = orig_face.copy()
    mx, mn = orig_face.max(axis=2), orig_face.min(axis=2)
    half = int(round(MIRROR_X - FX0))
    yy = np.arange(FH, dtype=np.float32)[:, None]
    white = np.array([255, 255, 255], np.float32)
    for sl in (np.s_[:, :half], np.s_[:, half:]):
        m = iris[sl]
        if not m.any():
            continue
        rows = np.where(m.any(axis=1))[0]
        v = np.clip((yy - rows[0]) / max(1, rows[-1] - rows[0]), 0, 1)
        t = np.clip((v - 0.44) / 0.12, 0, 1)
        t = (t * t * (3 - 2 * t))[..., None]
        flat = np.array(IRIS_SHADE, np.float32) * (1 - t) + np.array(IRIS, np.float32) * t
        o = orig_face[sl]
        # Contorno: oscuro y neutro. La franja de sombra del borrador es mas clara.
        contour = np.clip((70 - mx[sl]) / 40, 0, 1)[..., None]
        new = flat * (1 - contour) + o * contour
        # Brillos: claros y poco saturados; los que quedaban a la sombra se aclaran.
        shine = (mx[sl] > 120) & (mx[sl] - mn[sl] < 50)
        lit = np.where((mn[sl] > 185)[..., None], o, o * 0.4 + white * 0.6)
        new = np.where(shine[..., None], lit, new)
        out[sl] = np.where(m[..., None], new, o)
    return out


def iris_piece(iris_rgb, iris, extra=64):
    """Iris como pieza suelta. Se alarga hacia arriba: esa parte la tapa la
    pestana en el dibujo y solo se ve cuando la mirada baja o el ojo se abre mas."""
    piece = Piece()
    rgb = iris_rgb.copy()
    alpha = iris.astype(np.float32)
    half = int(round(MIRROR_X - FX0))
    columns = np.unique(np.where(iris)[1])
    for eye in (columns[columns < half], columns[columns >= half]):
        for x in eye:
            col = np.where(iris[:, x])[0]
            top = col[0]
            y0 = max(0, top - extra)
            # Lisa, del tono de arriba; el contorno sigue subiendo por los dos lados.
            side = min(x - eye[0], eye[-1] - x) < 6
            rgb[y0:top, x] = iris_rgb[min(top + 10, col[-1]), x] if side else IRIS_SHADE
            alpha[y0:top, x] = 1.0
    piece.paste(rgb, alpha)
    return piece


# Borde del mechon lateral junto a cada ojo, de arriba abajo: la linea que la
# punta exterior de la pestana tapa en el dibujo. Medido a ojo, como el resto.
CORNER_LINES = {
    "left": ((1522, 1230), (1524, 1300), (1528, 1340), (1537, 1400)),
    "right": ((2452, 1230), (2453, 1295), (2443, 1345), (2432, 1400)),
}


def repair_corners(base_face, orig_face, eyes_mask, opening):
    """Rehace la comisura exterior de la cara en blanco.

    chibi_layers.py rellena de piel toda la zona del ojo, pero la punta
    exterior de la pestana pisaba el mechon lateral y su borde: al bajar el
    parpado asomaba ahi un parche de piel sobre el pelo. Bajo la punta se
    pinta pelo por fuera de CORNER_LINES, piel por dentro y la linea encima.
    """
    cols = np.where(opening.any(axis=0))[0]
    half = int(round(MIRROR_X - FX0))
    if not (cols < half).any() or not (cols >= half).any():
        return base_face, 0
    xs = np.arange(FW, dtype=np.float32)[None, :]
    ys = np.arange(FH, dtype=np.float32) + FY0
    lash = eyes_mask & (orig_face.max(axis=2) < 80)
    piece = Piece()
    piece.paste(base_face, np.ones((FH, FW), np.float32))
    total = 0
    for name, zone, outside in (("left", xs < cols[cols < half].min() + 12, -1),
                                ("right", xs > cols[cols >= half].max() - 12, 1)):
        pts = np.array(CORNER_LINES[name], np.float32)
        tip = grow(lash & zone, 3) & zone
        x_line = np.interp(ys, pts[:, 1], pts[:, 0])[:, None] - FX0
        hair_side = (xs - x_line) * outside > 0
        piece.paint((tip & hair_side).astype(np.float32), HAIR)
        piece.paint((tip & ~hair_side).astype(np.float32), SKIN)
        dense = np.stack([np.interp(ys, pts[:, 1], pts[:, 0]), ys], axis=1)
        dense = dense[(ys >= pts[0, 1]) & (ys <= pts[-1, 1])]
        piece.paint(stroke_mask(dense, 6.5) * grow(tip, 2), LINE)
        total += int(tip.sum())
    return piece.rgb, total


def eye_state(orig_face, eyes_mask, parts, level, tilt=0.0, droop=0.0, lower=None):
    """Un estado de parpado, en dos piezas: el blanco del ojo y las lineas.

    El iris va aparte y el reproductor lo dibuja entre las dos, recortado por
    el blanco. level 0 = ojo abierto del borrador; 1 = cerrado; negativo = mas
    abierto que el borrador. lower = (extremos, centro): cuanto sube el
    parpado inferior, como fraccion del alto del ojo.
    """
    opening, sclera, _ = parts
    xx = np.arange(FW, dtype=np.float32)[None, :] + FX0
    yy = np.arange(FH, dtype=np.float32)[:, None] + FY0
    cols = opening.any(axis=0)
    top = np.where(cols, opening.argmax(axis=0), FH)[None, :] + FY0           # primera fila del hueco
    hide = np.zeros((FH, FW), bool)       # lo que el parpado superior tapa
    old_lash = np.zeros((FH, FW), bool)   # pestana del borrador, cuando se redibuja mas arriba
    extra = np.zeros((FH, FW), bool)      # hueco que se gana al abrir mas el ojo
    hide_low = np.zeros((FH, FW), bool)   # lo que tapa el parpado inferior
    low_curves = []
    left = lash_curve(level, tilt, droop)
    for pts, side in ((left, xx < MIRROR_X), (mirror(left), xx >= MIRROR_X)):
        order = np.argsort(pts[:, 0])
        y_lid = np.interp(xx[0], pts[order, 0], pts[order, 1])[None, :]
        if level > 0:
            hide |= side & ((yy < y_lid + 2) if level < 1 else True)
        elif level < 0:
            over_eye = side & cols[None, :] & (yy < top + 2)
            old_lash |= over_eye
            extra |= over_eye & (yy > y_lid)
        if lower:
            # Arco hacia arriba: el parpado inferior sube mas en el centro.
            xs = np.where(cols & side[0])[0]
            if len(xs) < 12:              # ese lado no tiene hueco de ojo
                continue
            rows = np.where(opening[:, xs].any(axis=1))[0] + FY0
            t = np.clip((np.arange(FW) - xs[0]) / max(1, xs[-1] - xs[0]), 0, 1)
            rise = lower[0] + (lower[1] - lower[0]) * np.sin(np.pi * t)
            y_low = rows[-1] - rise * (rows[-1] - rows[0])
            hide_low |= side & (yy > y_low[None, :])
            # La linea del parpado solo donde corta el hueco del ojo.
            keep = xs[(y_low[xs] > top[0, xs]) & (xs > xs[0] + 4) & (xs < xs[-1] - 4)]
            if len(keep) > 1:
                low_curves.append(np.stack([keep + FX0, y_low[keep]], axis=1))

    # Blanco del ojo: el del borrador (con su sombra gris), extendido por
    # cercania a lo que tapaba el iris. Sin eso, al mover el iris quedaba un
    # filo blanco donde estuvo su borde.
    clean = cv2.erode(sclera.astype(np.uint8), disk(2)) > 0
    hole = opening | extra
    white_rgb = np.full_like(orig_face, 255.0)
    if clean.any():
        fill = nearest_fill(orig_face, hole & ~clean, clean)
        smooth = cv2.medianBlur(fill.clip(0, 255).astype(np.uint8), 21).astype(np.float32)
        white_rgb = np.where((hole & ~clean)[..., None], smooth, fill)
        shade = clean & (orig_face.max(axis=2) < 225)          # sombra de la pestana sobre el blanco
        if shade.any():
            white_rgb[extra] = np.median(orig_face[shade], axis=0)
    white = Piece()
    white.paste(white_rgb, (hole & ~hide & ~hide_low).astype(np.float32))

    lines = Piece()
    lines.paste(orig_face, (eyes_mask & ~opening & ~hide & ~old_lash & ~hide_low).astype(np.float32))
    if level != 0:
        w0 = 30 - 13 * max(level, 0)
        t = np.linspace(0, 1, len(left))
        widths = w0 * (0.42 + 0.58 * np.sin(np.pi * t) ** 0.8)
        for pts, out_dir in ((left, -1.0), (mirror(left), 1.0)):
            lines.paint(stroke_mask(pts, widths), LINE)
            if level > 0:                                      # colita exterior
                tip = pts[0] + (out_dir * 40, 12 + 6 * level)
                lines.paint(stroke_mask(np.array([pts[0], tip]), [widths[0] + 4, 2]), LINE)
    for pts in low_curves:
        t = np.linspace(0, 1, len(pts))
        lines.paint(stroke_mask(pts, 3 + 5 * np.sin(np.pi * t)), LINE)
    return white, lines


# ---------- cejas ----------------------------------------------------------------
BROW = dict(outer=(1570, 1128), apex=(1705, 1104), inner=(1838, 1126))


def brow_pts(d_outer=0, d_apex=0, d_inner=0, shift=(0, 0)):
    o = (BROW["outer"][0] + shift[0], BROW["outer"][1] + d_outer + shift[1])
    a = (BROW["apex"][0] + shift[0], BROW["apex"][1] + d_apex + shift[1])
    i = (BROW["inner"][0] + shift[0], BROW["inner"][1] + d_inner + shift[1])
    return bezier(o, through(o, a, i), i)


def brows_piece(left_kw=None, right_kw=None):
    """Las dos cejas. Todas salen de aqui, tambien las de reposo, para que el
    acabado no cambie de una cara a otra: finas, del color del pelo y con el
    trazo del dibujo, como pide la paleta, y la punta exterior afilada."""
    piece = Piece()
    left_kw = left_kw or {}
    t = np.linspace(0, 1, 240)
    widths = 3 + 11 * t**0.6 * (1 - 0.35 * t**6)
    for pts in (brow_pts(**left_kw), mirror(brow_pts(**(right_kw or left_kw)))):
        piece.paint(stroke_mask(pts, widths + 6), LINE)
        piece.paint(stroke_mask(pts[10:], widths[10:]), HAIR)
    return piece


# ---------- bocas ----------------------------------------------------------------
MOUTH_C = (1990, 1637)


def mouth_line(p0, apex, p2, width=6.5):
    piece = Piece()
    pts = bezier(p0, through(p0, apex, p2), p2, 80)
    piece.paint(stroke_mask(pts, width), LINE)
    return piece


def mouth_open(w, h):
    piece = Piece()
    cx, cy = MOUTH_C
    top = bezier((cx - w / 2, cy - h * 0.35), (cx, cy - h * 0.62), (cx + w / 2, cy - h * 0.35), 60)
    bottom = bezier((cx + w / 2, cy - h * 0.35), (cx, cy + h * 1.05), (cx - w / 2, cy - h * 0.35), 60)
    shape = np.vstack([top, bottom])
    inside = poly_mask(shape)
    piece.paint(inside, LINE)
    if h >= 24:  # la lengua asoma en las bocas grandes
        tongue = ellipse_mask((cx, cy + h * 0.42), (w * 0.3, h * 0.2))
        piece.paint(tongue * inside, BLUSH, 0.85)
    return piece


def mouth_oval(rx, ry, dy=0.0, inner=0.0):
    """Boca redonda: la «o» pequena de la sorpresa o el bostezo."""
    piece = Piece()
    cx, cy = MOUTH_C
    outside = ellipse_mask((cx, cy + dy), (rx, ry))
    piece.paint(outside, LINE)
    if inner:
        piece.paint(ellipse_mask((cx, cy + dy + ry * 0.25), (rx * inner, ry * inner * 0.8)) * outside, BLUSH, 0.85)
    return piece


# ---------- programa -------------------------------------------------------------
def main():
    src, layers, out = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
    if len(sys.argv) > 5:
        load_pose(sys.argv[5])
    assets = out / "assets"
    assets.mkdir(parents=True, exist_ok=True)
    layout = json.loads((layers / "layout.json").read_text(encoding="utf-8"))

    rgb = read_rgb(src)
    face = (slice(FY0, FY1), slice(FX0, FX1))
    orig_face = rgb[face]
    m_eyes = read_mask(layers / "mask_eyes.png")[face]

    pieces = {}

    # Ojos. Cada estado de parpado son dos piezas (blanco y lineas); el iris
    # es una pieza aparte que el reproductor mueve entre las dos. Abiertos =
    # borrador; el resto, parpado bajado sobre el borrador.
    parts = split_eyes(orig_face, m_eyes)
    pieces["iris"] = iris_piece(recolor_iris(orig_face, parts[2]), parts[2])
    eye_states = {}
    for state, kw in {
        "eyes_open": dict(level=0.0), "eyes_lid12": dict(level=0.12), "eyes_lid22": dict(level=0.22),
        "eyes_lid38t": dict(level=0.38, tilt=26), "eyes_half": dict(level=0.55), "eyes_closed": dict(level=1.0),
        # Caras nuevas: mas abiertos (sorpresa), en arco (feliz) y caidos (sueno).
        "eyes_wide": dict(level=-0.17), "eyes_smile": dict(level=0.18, lower=(0.2, 0.36)),
        "eyes_sleepy": dict(level=0.62, droop=18),
    }.items():
        white, lines = eye_state(orig_face, m_eyes, parts, **kw)
        pieces[f"{state}_lines"] = lines
        eye_states[state] = {"white": None, "lines": f"{state}_lines"}
        if kw["level"] < 1:
            pieces[f"{state}_white"] = white
            eye_states[state]["white"] = f"{state}_white"
    print(f"ojos: hueco={int(parts[0].sum())} px, blanco={int(parts[1].sum())} px, iris={int(parts[2].sum())} px")

    # Cejas: todas dibujadas con el mismo trazo; las de reposo siguen la
    # posicion de las del borrador (la base ya trae esa zona sin cejas).
    up_in = dict(d_outer=30, d_apex=-8, d_inner=-62)             # arriba y hacia dentro
    pieces["brows_idle"] = brows_piece()
    pieces["brows_smirk"] = brows_piece({}, dict(shift=(0, -16), d_apex=-4))
    pieces["brows_thinking"] = brows_piece(dict(d_outer=2, d_apex=14, d_inner=40, shift=(8, 12)),
                                           dict(d_outer=-10, d_apex=-30, d_inner=-6, shift=(6, -24)))
    pieces["brows_annoyed"] = brows_piece(dict(d_outer=-26, d_apex=10, d_inner=62))
    pieces["brows_soft"] = brows_piece(up_in)
    pieces["brows_surprise"] = brows_piece(dict(d_apex=-18, shift=(0, -40)))
    pieces["brows_happy"] = brows_piece(dict(d_apex=-6, shift=(0, -6)))
    pieces["brows_shy"] = brows_piece(dict(up_in, shift=(0, -8)))
    pieces["brows_sleepy"] = brows_piece(dict(d_outer=14, shift=(0, 12)))
    pieces["brows_yawn"] = brows_piece(dict(d_outer=16, d_inner=-50, shift=(0, -12)))

    # Bocas cerradas, una por expresion, y tres aperturas para hablar.
    cx, cy = MOUTH_C
    pieces["mouth_idle"] = mouth_line((cx - 22, cy), (cx, cy), (cx + 22, cy))
    pieces["mouth_smirk"] = mouth_line((cx - 24, cy + 3), (cx + 2, cy + 5), (cx + 26, cy - 11))
    pieces["mouth_thinking"] = mouth_line((cx + 6, cy + 3), (cx + 16, cy + 1), (cx + 26, cy + 2))
    pieces["mouth_annoyed"] = mouth_line((cx - 24, cy + 8), (cx, cy - 7), (cx + 24, cy + 8))
    pieces["mouth_soft"] = mouth_line((cx - 16, cy - 2), (cx, cy + 4), (cx + 16, cy - 2))
    pieces["mouth_surprise"] = mouth_oval(10, 12, dy=2, inner=0.55)
    pieces["mouth_happy"] = mouth_line((cx - 25, cy - 4), (cx, cy + 9), (cx + 25, cy - 4))
    pieces["mouth_shy"] = mouth_line((cx - 10, cy + 2), (cx, cy - 1), (cx + 10, cy + 2))
    pieces["mouth_sleepy"] = mouth_line((cx - 12, cy + 1), (cx, cy + 3), (cx + 12, cy + 1))
    pieces["mouth_asleep"] = mouth_oval(6, 5, dy=2)
    pieces["mouth_yawn"] = mouth_oval(36, 52, dy=24, inner=0.55)
    pieces["mouth_open_s"] = mouth_open(32, 14)
    pieces["mouth_open_m"] = mouth_open(40, 27)
    pieces["mouth_open_l"] = mouth_open(46, 42)

    # Rubor: dos manchas suaves bajo los ojos.
    p = Piece()
    bx, by = BLUSH_C
    blush = np.maximum(ellipse_mask((bx, by), (78, 28), 14), ellipse_mask((2 * MIRROR_X - bx, by), (78, 28), 14))
    p.paint(blush, BLUSH, 0.9)
    pieces["blush"] = p

    # ---- Exportar a la resolucion del reproductor --------------------------------
    bx0, by0, bx1, by1 = layout["figure_bbox"]
    bx0, by0, bx1, by1 = bx0 - PAD, by0 - PAD, bx1 + PAD, by1 + PAD
    size = (int(round((bx1 - bx0) * SCALE)), int(round((by1 - by0) * SCALE)))
    face_rect = [int(round((FX0 - bx0) * SCALE)), int(round((FY0 - by0) * SCALE)), int(FW * SCALE), int(FH * SCALE)]

    for stale in assets.glob("eyes_*.png"):   # piezas de ojos de versiones anteriores
        stale.unlink()
    rt = {}
    for name in ("base", "glow", "outline"):
        l_rgb, l_a = read_rgba(layers / f"{name}.png")
        if name == "base":
            l_rgb[face], fixed = repair_corners(l_rgb[face], orig_face, m_eyes, parts[0])
            print(f"comisuras: {fixed} px rehechos bajo la punta de la pestana")
        rt[name] = resize_rgba(l_rgb[by0:by1, bx0:bx1], l_a[by0:by1, bx0:bx1], size)
        save_rgba(assets / f"{name}.png", *rt[name])
    for name, piece in pieces.items():
        rt[name] = resize_rgba(piece.rgb, piece.a, (face_rect[2], face_rect[3]))
        save_rgba(assets / f"{name}.png", *rt[name])

    # gaze: mirada de la expresion, de -1 a 1 (x positivo = derecha de la
    # pantalla, y positivo = arriba). setLookAt la sustituye mientras este activa.
    expressions = {
        "idle": dict(eyes="eyes_open", brows="brows_idle", mouth="mouth_idle", blush=0.0, gaze=[0, 0], glow=dict(level=1.0, pattern="steady")),
        "smirk": dict(eyes="eyes_lid22", brows="brows_smirk", mouth="mouth_smirk", blush=0.0, gaze=[0, 0], glow=dict(level=1.0, pattern="flash")),
        "thinking": dict(eyes="eyes_lid12", brows="brows_thinking", mouth="mouth_thinking", blush=0.0, gaze=[1, 0.6], glow=dict(level=0.9, pattern="pulse")),
        "annoyed": dict(eyes="eyes_lid38t", brows="brows_annoyed", mouth="mouth_annoyed", blush=0.0, gaze=[0, 0], glow=dict(level=0.7, pattern="steady")),
        "soft": dict(eyes="eyes_open", brows="brows_soft", mouth="mouth_soft", blush=0.45, gaze=[0, -0.8], glow=dict(level=0.6, pattern="steady")),
        "surprise": dict(eyes="eyes_wide", brows="brows_surprise", mouth="mouth_surprise", blush=0.0, gaze=[0, 0], glow=dict(level=1.3, pattern="flash")),
        "happy": dict(eyes="eyes_smile", brows="brows_happy", mouth="mouth_happy", blush=0.3, gaze=[0, 0], glow=dict(level=1.1, pattern="steady")),
        "shy": dict(eyes="eyes_lid12", brows="brows_shy", mouth="mouth_shy", blush=0.9, gaze=[-1, -0.7], glow=dict(level=0.8, pattern="steady")),
        "sleepy": dict(eyes="eyes_sleepy", brows="brows_sleepy", mouth="mouth_sleepy", blush=0.0, gaze=[0, -0.7], glow=dict(level=0.4, pattern="pulse")),
        # Sin emocion propia: las pide la presencia (dormida) o un gesto (bostezo).
        "asleep": dict(eyes="eyes_closed", brows="brows_sleepy", mouth="mouth_asleep", blush=0.0, gaze=[0, 0], glow=dict(level=0.25, pattern="pulse")),
        "yawn": dict(eyes="eyes_closed", brows="brows_yawn", mouth="mouth_yawn", blush=0.0, gaze=[0, 0], glow=dict(level=0.5, pattern="steady")),
    }
    gaze_max = [round(GAZE_MAX[0] * SCALE), round(GAZE_MAX[1] * SCALE)]
    manifest = {
        "kind": "sprite-layers",
        "name": MODEL_NAME,
        "version": "0.2",
        "provisional": True,
        "credits": CREDITS,
        "size": list(size),
        "layers": {"outline": "assets/outline.png", "base": "assets/base.png", "glow": "assets/glow.png"},
        "face": {
            "rect": face_rect,
            "pieces": {name: f"assets/{name}.png" for name in pieces},
            "eyes": eye_states,
            "iris": "iris",
            "gaze": {"max": gaze_max},
            "blink": {"open": "eyes_open", "half": "eyes_half", "closed": "eyes_closed", "interval_s": [2.5, 6.0], "duration_ms": 130},
            "mouth_open": ["mouth_open_s", "mouth_open_m", "mouth_open_l"],
            "mouth_thresholds": [0.12, 0.34, 0.6],
            "blush": "blush",
        },
        "expressions": expressions,
        "emotions": {"neutral": "idle", "divertida": "smirk", "pensativa": "thinking", "molesta": "annoyed", "vulnerable": "soft",
                     "sorprendida": "surprise", "feliz": "happy", "avergonzada": "shy", "somnolienta": "sleepy"},
    }
    (out / "avatar.manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")

    # ---- Hoja de contacto ---------------------------------------------------------
    w, h = size
    fx, fy, fw, fh = face_rect

    def eyes_layers(state, gaze):
        """Blanco, iris desplazado y recortado por el blanco, y lineas."""
        st = eye_states[state]
        out_layers = []
        if st["white"]:
            w_rgb, w_a = rt[st["white"]]
            out_layers.append((w_rgb, w_a))
            dx = int(round(gaze[0] * gaze_max[0]))
            dy = int(round(-gaze[1] * gaze_max[1]))
            i_rgb, i_a = (np.roll(arr, (dy, dx), axis=(0, 1)) for arr in rt["iris"])
            out_layers.append((i_rgb, i_a * w_a))
        out_layers.append(rt[st["lines"]])
        return out_layers

    def figure(expr, mouth=None, eyes=None, bg=BG, outline=False, gaze=None):
        e = expressions[expr]
        rgb_c = np.empty((h, w, 3), np.float32)
        rgb_c[:] = bg
        a_c = np.ones((h, w), np.float32)
        if outline:
            rgb_c, a_c = over(rgb_c, a_c, *rt["outline"])
        rgb_c, a_c = over(rgb_c, a_c, *rt["base"])
        sub_rgb, sub_a = rgb_c[fy:fy + fh, fx:fx + fw], a_c[fy:fy + fh, fx:fx + fw]
        for p_rgb, p_a in eyes_layers(eyes or e["eyes"], gaze if gaze is not None else e["gaze"]):
            sub_rgb, sub_a = over(sub_rgb, sub_a, p_rgb, p_a)
        for name, opacity in ((mouth or e["mouth"], 1), ("blush", e["blush"]), (e["brows"], 1)):
            p_rgb, p_a = rt[name]
            sub_rgb, sub_a = over(sub_rgb, sub_a, p_rgb, p_a * opacity)
        rgb_c[fy:fy + fh, fx:fx + fw] = sub_rgb
        g_rgb, g_a = rt["glow"]
        rgb_c, _ = over(rgb_c, a_c, g_rgb, np.clip(g_a * e["glow"]["level"], 0, 1))
        return rgb_c

    def label(img, text):
        img8 = np.ascontiguousarray(img.clip(0, 255).astype(np.uint8))
        cv2.putText(img8, text, (10, 26), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (207, 241, 255), 2, cv2.LINE_AA)
        return img8.astype(np.float32)

    names = list(expressions)
    row1 = [label(cv2.resize(figure(n), (w * 620 // h, 620), interpolation=cv2.INTER_AREA), n) for n in names[:5]]
    face_w = row1[0].shape[1]
    face_h = face_w * fh // fw
    crop = lambda img: cv2.resize(img[fy:fy + fh, fx:fx + fw], (face_w, face_h), interpolation=cv2.INTER_AREA)
    faces = [label(crop(figure(n)), n) for n in names]
    face_rows = [faces[i:i + 5] for i in range(0, len(faces), 5)]
    row3 = [label(crop(figure("idle", mouth=m)), t) for m, t in
            (("mouth_idle", "boca cerrada"), ("mouth_open_s", "boca s"), ("mouth_open_m", "boca m"), ("mouth_open_l", "boca l"))]
    row3.append(label(crop(figure("idle", eyes="eyes_half")), "parpadeo medio"))
    row4 = [label(crop(figure("idle", eyes="eyes_closed")), "ojos cerrados"),
            label(crop(figure("soft", mouth="mouth_open_s")), "soft hablando"),
            label(crop(figure("annoyed", mouth="mouth_open_m")), "annoyed hablando")]
    thumbs = np.empty((face_h, face_w * 2, 3), np.float32)
    thumbs[:] = BG
    x = 12
    for bg_c in (BG, (236, 238, 242)):
        for px in (128, 64):
            t_img = cv2.resize(figure("idle", bg=bg_c, outline=True), (px * w // h, px), interpolation=cv2.INTER_AREA)
            thumbs[40:40 + px, x:x + t_img.shape[1]] = t_img
            x += t_img.shape[1] + 16
    row4.append(label(thumbs, "miniaturas 128 y 64 px, oscuro y claro"))
    row5 = [label(crop(figure("idle", gaze=g)), t) for g, t in
            (([-1, 0], "mirada izquierda"), ([1, 0], "mirada derecha"), ([0, 1], "mirada arriba"),
             ([0, -1], "mirada abajo"), ([1, 1], "arriba-derecha"))]

    def hstack(row, width):
        img = np.hstack(row)
        if img.shape[1] < width:
            pad = np.empty((img.shape[0], width - img.shape[1], 3), np.float32)
            pad[:] = BG
            img = np.hstack([img, pad])
        return img

    width = face_w * 5
    sheet = np.vstack([hstack(r, width) for r in (row1, *face_rows, row3, row4, row5)])
    save_rgb(out / "hoja-de-contacto.png", sheet)

    # ---- Comprobacion de paleta ---------------------------------------------------
    palette = json.loads(Path(sys.argv[4]).read_text(encoding="utf-8"))["colors"] if len(sys.argv) > 4 else {}
    if palette:
        cols = np.array([[int(c["hex"][i:i + 2], 16) for i in (1, 3, 5)] for c in palette.values()], np.float32)
        img = figure("idle")
        fig_a = rt["base"][1] > 0.99
        px = img[fig_a]
        d = np.linalg.norm(px[:, None, :] - cols[None, :, :], axis=2).min(axis=1)
        print(f"paleta: {100 * (d < 12).mean():.1f}% de la figura a menos de 12 niveles de un color canonico; "
              f"{100 * (d < 30).mean():.1f}% a menos de 30")

    print(f"size={size} face_rect={face_rect} piezas={len(pieces)}")
    total = sum(f.stat().st_size for f in assets.glob('*.png'))
    print(f"assets={len(list(assets.glob('*.png')))} archivos, {total / 1e6:.2f} MB")


if __name__ == "__main__":
    main()
