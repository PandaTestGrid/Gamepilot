"""Screenshot-like news fixtures: actual glyphs, white margins, photos and repeated icons."""
from __future__ import annotations

from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

from gamepilot.nav.canvas import Canvas
from gamepilot.nav.stitcher import Outcome, Stitcher


def news_page(seed: int = 1) -> np.ndarray:
    font_path = Path("C:/Windows/Fonts/msyh.ttc")
    chinese = font_path.exists()
    if not chinese:
        font_path = Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")
    font = ImageFont.truetype(str(font_path), 18) if font_path.exists() else ImageFont.load_default(size=18)
    image = Image.new("RGB", (480, 1800), "white")
    draw = ImageDraw.Draw(image)
    for i, top in enumerate(range(20, 1800, 180)):
        title = f"新闻 {i + seed * 13}：城市发展与科技生活" if chinese else f"News {i + seed * 13}: City life and technology"
        body = "今日报道 阅读更多 关注最新消息" if chinese else "Latest reports: read more, follow the news"
        draw.text((20, top), title, font=font, fill=(20, 20, 20))
        draw.text((20, top + 30), body, font=font, fill=(80, 80, 80))
        # Structured photo-like shapes, not a random-pixel registration oracle.
        color = ((i * 43 + seed * 17) % 180, 110, (i * 71 + 40) % 210)
        draw.rectangle((24, top + 65, 220, top + 145), fill=color)
        draw.ellipse((55 + i * 3, top + 70, 120 + i * 3, top + 130), fill=(240, 185, 95))
        draw.polygon([(120, top + 145), (170, top + 85), (215, top + 145)], fill=(20, 70, 50))
        for x in (270, 320, 370, 420):
            draw.ellipse((x, top + 105, x + 12, top + 117), outline=(120, 120, 120), width=2)
        draw.line((20, top + 165, 460, top + 165), fill=(220, 220, 220))
    return np.asarray(image)[:, :, ::-1].copy()


def test_news_scroll_preserves_every_original_pixel_and_png(tmp_path):
    page = news_page()
    stitcher = Stitcher()
    for top in (0, 83, 166, 249, 332, 415):
        assert stitcher.feed(page[top:top + 500]) is Outcome.PLACED
        assert stitcher.frame_rect == (0, top, 480, 500)
    result = stitcher.image()
    assert np.array_equal(result, page[:915])
    path = tmp_path / "news.png"
    assert cv2.imwrite(str(path), result)
    assert np.array_equal(cv2.imread(str(path)), page[:915])


def test_canvas_overlap_has_one_original_source_not_average():
    first = news_page()[:500]
    second = first.copy()
    second[40:100, 40:200] = (10, 200, 20)
    canvas = Canvas()
    canvas.place(first, (0, 0))
    canvas.place(second, (0, 0))
    assert np.array_equal(canvas.image(), first)


def test_periodic_icons_without_unique_evidence_are_rejected():
    tile = np.full((60, 300, 3), 255, np.uint8)
    for x in range(10, 290, 40):
        cv2.circle(tile, (x, 25), 9, (20, 80, 150), 2)
    page = np.tile(tile, (20, 1, 1))
    stitcher = Stitcher()
    stitcher.feed(page[:360])
    assert stitcher.feed(page[25:385]) is Outcome.UNALIGNED
    assert stitcher.size == (300, 360)


def test_fixed_header_does_not_register_unrelated_body():
    page = news_page()
    frame = page[:500].copy()
    other = news_page(9)[600:1100].copy()
    other[:110] = frame[:110]
    stitcher = Stitcher()
    stitcher.feed(frame)
    assert stitcher.feed(other) is Outcome.UNALIGNED
    assert stitcher.placed == 1
    # A rejected page must not poison the last accepted reference.
    assert stitcher.feed(page[83:583]) is Outcome.PLACED
    assert stitcher.frame_rect == (0, 83, 480, 500)


def test_fixed_header_scroll_is_either_correct_or_rejected():
    page = news_page()
    stitcher = Stitcher()
    for top in (0, 83, 166, 249):
        frame = page[top:top + 500].copy()
        frame[:60] = page[:60]
        outcome = stitcher.feed(frame)
        if outcome is Outcome.PLACED:
            assert stitcher.frame_rect == (0, top, 480, 500)
        else:
            assert outcome is Outcome.UNALIGNED
    # No claim of automatically removing sticky UI from the first observation.
    assert np.array_equal(stitcher.image()[:60], page[:60])


def test_adjacent_reference_must_independently_confirm_canvas_candidate(monkeypatch):
    from gamepilot.nav.registration import Alignment
    page = news_page()
    stitcher = Stitcher()
    stitcher.feed(page[:500])
    monkeypatch.setattr("gamepilot.nav.stitcher.register", lambda *args, **kwargs: Alignment(0, 83, 1., .8))
    assert stitcher.feed(news_page(7)[700:1200]) is Outcome.UNALIGNED
    assert stitcher.size == (480, 500)


def test_cancelled_registration_does_not_publish_partial_state():
    stitcher = Stitcher()
    page = news_page()
    stitcher.feed(page[:500])
    assert stitcher.feed(page[83:583], cancelled=lambda: True) is Outcome.SKIPPED
    assert stitcher.frame_rect == (0, 0, 480, 500)
    assert np.array_equal(stitcher.image(), page[:500])


def test_small_animation_does_not_ghost_existing_content():
    page = news_page()
    stitcher = Stitcher()
    stitcher.feed(page[:500])
    frame = page[83:583].copy()
    frame[220:250, 300:340] = (220, 0, 20)
    assert stitcher.feed(frame) is Outcome.PLACED
    assert np.array_equal(stitcher.image()[:500], page[:500])


def test_subpixel_translation_does_not_blur_prior_pixels():
    page = news_page()
    stitcher = Stitcher()
    stitcher.feed(page[:500])
    frame = cv2.warpAffine(page[83:583], np.float32([[1, 0, .2], [0, 1, .2]]), (480, 500), borderMode=cv2.BORDER_REPLICATE)
    outcome = stitcher.feed(frame)
    assert outcome in (Outcome.PLACED, Outcome.UNALIGNED)
    assert np.array_equal(stitcher.image()[:500], page[:500])
    if outcome is Outcome.PLACED:
        assert stitcher.frame_rect == (0, 83, 480, 500)
