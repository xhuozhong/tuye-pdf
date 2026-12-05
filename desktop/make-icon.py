from pathlib import Path

from PIL import Image, ImageChops, ImageDraw


HERE = Path(__file__).resolve().parent
CANVAS_SIZE = 1024
SCALE = CANVAS_SIZE // 256


def coords(*values):
    return tuple(value * SCALE for value in values)


def draw_icon():
    size = (CANVAS_SIZE, CANVAS_SIZE)
    mask = Image.new("L", size)
    ImageDraw.Draw(mask).rounded_rectangle(coords(7, 7, 249, 249), radius=54 * SCALE, fill=255)
    ramp = Image.linear_gradient("L").resize(size)
    diagonal = ImageChops.add(ramp, ramp.transpose(Image.Transpose.ROTATE_270), scale=2)
    icon = Image.composite(Image.new("RGB", size, "#0B3D32"), Image.new("RGB", size, "#165846"), diagonal)
    icon.putalpha(mask)
    draw = ImageDraw.Draw(icon)

    # The back sheet stays visible along two edges, even at sixteen pixels.
    draw.rounded_rectangle(coords(44, 68, 174, 225), radius=14 * SCALE, fill="#8ED4B7")

    # A single uninterrupted page replaces the former split horizontal bars.
    # The cut corner defines the document silhouette without a letter or badge.
    face = Image.new("L", size)
    face_draw = ImageDraw.Draw(face)
    face_draw.rounded_rectangle(coords(76, 31, 210, 207), radius=12 * SCALE, fill=255)
    face_draw.polygon([coords(164, 31), coords(210, 31), coords(210, 77)], fill=0)
    icon.paste("#FEFFF9", (0, 0, *size), face)
    draw.polygon([coords(164, 31), coords(210, 77), coords(164, 77)], fill="#6DBC98")

    # One photo vignette conveys images on a page, rather than receipt text.
    photo = Image.new("RGBA", size)
    photo_draw = ImageDraw.Draw(photo)
    photo_draw.rounded_rectangle(coords(97, 113, 190, 182), radius=8 * SCALE, fill="#D5EFE2")
    photo_draw.ellipse(coords(157, 124, 173, 140), fill="#6DBC98")
    photo_draw.polygon([coords(97, 166), coords(123, 137), coords(151, 168), coords(169, 151), coords(190, 173), coords(190, 182), coords(97, 182)], fill="#2A8062")
    photo_mask = Image.new("L", size)
    ImageDraw.Draw(photo_mask).rounded_rectangle(coords(97, 113, 190, 182), radius=8 * SCALE, fill=255)
    icon.paste(photo, (0, 0), photo_mask)
    return icon.resize((512, 512), Image.Resampling.LANCZOS)


image = draw_icon()
image.save(HERE.parent / "src" / "tuye-icon.png", optimize=True)
image.save(HERE / "tuye.ico", sizes=[(size, size) for size in (16, 24, 32, 48, 64, 128, 256)])
