"""增量拼接器：一帧一帧吃截图，累积成大图。纯逻辑，不碰线程与文件。

规则很简单：
1. 第一帧放在原点；
2. 后续帧先和已拼画布配准（`registration.register`），找到可信位置才放，找不到就丢弃；
3. 位置和上一帧几乎一样（< `MIN_SHIFT`）说明画面没动，跳过，不重复叠加；
4. 重叠区保留首次观察的原像素，仅追加未知区域（`canvas.Canvas`）。

没有「小地图专用模式」「整屏滚动模式」之分，也没有任何固定掩码：用户框什么就拼什么。
不做前景淡化或固定栏自动裁剪；不能可靠确认位移时宁可拒绝。
"""

from __future__ import annotations

from collections import OrderedDict
from collections.abc import Callable
from enum import Enum
from weakref import ref

import cv2
import numpy as np

from .canvas import Canvas, CanvasLimitError
from .canvas_sources import CanvasSources
from .continuation import localize_seed
from .exact_native import exact_native_position
from .launcher_deformation import is_launcher_deformation
from .observable_content import observable_content
from .overlap_verification_cache import verification_scope
from .processing import ensure_bgr8
from .registration import MATCH_THRESHOLD, OVERLAP_THRESHOLD, Alignment, register, to_gray, verify_overlap
from .scroll_deformation import is_scroll_deformation
from .source_frame_registration import register_source_frame
from .source_pose import PoseEstimate, SourceAnchor, commit_anchor, estimate_pose
from .source_reference_pose import confirm_reference_pose
from .static_alignment import StaticEvidence, static_alignment

#: 小于这个边长的帧不参与拼接（模板太小，匹配不可靠）
MIN_FRAME_SIDE = 16
#: 位移小于这个值（px）视为画面没动
MIN_SHIFT = 1
#: 连续配准失败多少帧后给出提示
MAX_FAILURES = 8

ERROR_UNALIGNED = "当前画面与已采集内容无法对齐，已保留拼接结果"
ERROR_TOO_LARGE = "地图达到容量上限（长边32768像素或总计1.34亿像素），已有结果可保存"


class Outcome(Enum):
    PLACED = "placed"  # 放进了画布
    UNCHANGED = "unchanged"  # 画面没动，没必要再叠
    UNALIGNED = "unaligned"  # 和已拼内容对不上
    WAITING = "waiting-content"  # 暂无可观测位移，或同内容拉伸尚未恢复
    SKIPPED = "skipped"  # 太小 / 尺寸变了 / 画布已满


class Stitcher:
    def __init__(self, *, verification_runner=None) -> None:
        self._verification_runner = verification_runner
        self.match_threshold = .5
        self.min_overlap = .25
        self.frames = 0
        self.placed = 0
        self.error: str | None = None
        self._canvas = Canvas()
        self._canvas_sources = CanvasSources()
        self._position = (0, 0)
        self._velocity = (0, 0)  # 上一次放置相对再上一次的位移，用来外推下一帧位置
        self._frame_size: tuple[int, int] | None = None
        self._failures = 0
        self._full = False
        self._last_gray: np.ndarray | None = None
        self._last_reference: np.ndarray | None = None
        self._last_source_pose: tuple[float, float] | None = None
        self._last_source_index: int | None = None
        self._static_evidence: StaticEvidence | None = None
        self.last_diagnostic: dict = {}
        self._source_anchors: tuple[SourceAnchor, ...] = ()
        self._source_memo_anchors = self._source_anchors
        self._source_memo: OrderedDict[int, tuple[ref, tuple, str, PoseEstimate]] = OrderedDict()

    def seed(self, image: np.ndarray, coverage: np.ndarray) -> None:
        """Restore a map without inventing frame size, source anchors or placements."""
        if self.frames or not self._canvas.empty:
            raise ValueError("拼接已开始，不能载入底图")
        self._canvas.seed(ensure_bgr8(image), coverage)

    def _estimate_source_pose(self, gray: np.ndarray, image: np.ndarray) -> PoseEstimate:
        # Pure compute cache, not committed stitching state. Never retain native
        # pixels strongly or reuse results for writable caller-owned captures.
        if self._source_memo_anchors is not self._source_anchors:
            self._source_memo.clear()
            self._source_memo_anchors = self._source_anchors
        eligible = isinstance(image, np.ndarray) and not image.flags.writeable and image.flags.owndata
        key = id(image)
        cached = self._source_memo.get(key) if eligible else None
        if (cached is not None and cached[0]() is image
                and cached[1] == image.shape and cached[2] == image.dtype.str):
            self._source_memo.move_to_end(key)
            self.last_diagnostic["source_pose_cache_hit"] = True
            return cached[3]
        result = estimate_pose(self._source_anchors, gray)
        result = confirm_reference_pose(self._source_anchors, self._last_gray,
                                        self._last_source_pose, self._last_source_index,
                                        gray, result)
        if eligible and result.status == "insufficient":
            self._source_memo[key] = (ref(image), image.shape, image.dtype.str, result)
            self._source_memo.move_to_end(key)
            while len(self._source_memo) > 8:
                self._source_memo.popitem(last=False)
        return result

    @property
    def last_reference(self) -> np.ndarray | None:
        """Immutable native BGR snapshot of the last placed frame (not canvas/preview)."""
        return self._last_reference

    @property
    def full(self) -> bool:
        return self._full

    def reset_prediction(self) -> None:
        """暂停后不再沿用暂停前的速度预测。"""
        self._velocity = (0, 0)

    @property
    def content_revision(self) -> int:
        """Native canvas content identity, independent of viewport placements."""
        return self._canvas.content_revision

    @property
    def size(self) -> tuple[int, int]:
        return self._canvas.size

    @property
    def origin(self) -> tuple[int, int]:
        """累计成图左上角的世界坐标。"""
        return self._canvas.origin

    @property
    def frame_rect(self) -> tuple[int, int, int, int] | None:
        """最近成功放置帧的世界矩形 (x, y, width, height)。"""
        if not self.placed or self._frame_size is None:
            return None
        return (*self._position, *self._frame_size)

    def image(self) -> np.ndarray | None:
        return self._canvas.image()

    def coverage(self) -> np.ndarray | None:
        return self._canvas.coverage()

    def add(self, image: np.ndarray) -> bool:
        """喂一帧；真正放进画布返回 True。需要区分原因时用 `feed`。"""
        return self.feed(image) is Outcome.PLACED

    def feed(self, image: np.ndarray, **kwargs) -> Outcome:
        token = MATCH_THRESHOLD.set(self.match_threshold)
        overlap_token = OVERLAP_THRESHOLD.set(self.min_overlap)
        try:
            return self._feed_scoped(image, **kwargs)
        finally:
            MATCH_THRESHOLD.reset(token)
            OVERLAP_THRESHOLD.reset(overlap_token)

    @verification_scope
    def _feed_scoped(self, image: np.ndarray, *, cancelled: Callable[[], bool] | None = None, diagnostic: dict | None = None, speculative: bool = False) -> Outcome:
        """Try a buffered keyframe; rejected speculation never changes history.

        PLACED and independently verified UNCHANGED commit normally. Only small
        bookkeeping state is saved: the canvas is never copied or rolled back.
        Registration and adjacent validation finish before any canvas write.
        """
        if not speculative:
            return self._feed(image, cancelled=cancelled, diagnostic=diagnostic)
        state = (self.frames, self._failures, self.error, self._velocity,
                 self._frame_size, self._full, self.last_diagnostic)
        # Do not let a caller reusing the last diagnostic dict clear committed
        # evidence before we know whether this speculative attempt will commit.
        evidence: dict = {}
        outcome = self._feed(image, cancelled=cancelled, diagnostic=evidence, speculative=True)
        if diagnostic is not None and diagnostic is not state[-1]:
            diagnostic.clear()
            diagnostic.update(evidence)
        if outcome not in (Outcome.PLACED, Outcome.UNCHANGED):
            (self.frames, self._failures, self.error, self._velocity,
             self._frame_size, self._full, self.last_diagnostic) = state
        return outcome

    def _feed(self, image: np.ndarray, *, cancelled: Callable[[], bool] | None = None, diagnostic: dict | None = None, speculative: bool = False) -> Outcome:
        self.last_diagnostic = diagnostic if diagnostic is not None else {}
        self.last_diagnostic.clear()
        self.last_diagnostic.update(stage="skipped", candidate_count=0)
        if cancelled is not None and cancelled():
            return Outcome.SKIPPED
        frame = ensure_bgr8(image)
        height, width = frame.shape[:2]
        if min(height, width) < MIN_FRAME_SIDE:
            return Outcome.SKIPPED
        self.frames += 1
        if self._full:
            return Outcome.SKIPPED
        if self._frame_size is not None and (width, height) != self._frame_size:
            return Outcome.SKIPPED
        gray = to_gray(frame)
        # Strong edges are required only to bootstrap an empty canvas. Once a
        # reference exists, native overlap verification decides whether even a
        # low-contrast coast/road contains enough evidence for a translation.
        if ((self._frame_size is None and not observable_content(gray))
                or int(gray.max()) - int(gray.min()) < 3):
            self.last_diagnostic["stage"] = "waiting-content"
            self._velocity = (0, 0)
            self._failures = 0
            if self.error == ERROR_UNALIGNED:
                self.error = None
            return Outcome.WAITING
        if self._frame_size is None:
            if cancelled is not None and cancelled():
                return Outcome.SKIPPED
            if not self._canvas.empty:
                # No adjacent capture exists yet. The saved canvas must independently
                # localize AND verify this first frame before any pixel is written.
                alignment = localize_seed(self._canvas, gray, cancelled=cancelled,
                                          diagnostic=self.last_diagnostic)
                if cancelled is not None and cancelled():
                    return Outcome.SKIPPED
                if alignment is None:
                    self.last_diagnostic["continuation"] = "localization-failed"
                    self._failures += 1
                    if self._failures >= MAX_FAILURES:
                        self.error = ERROR_UNALIGNED
                    return Outcome.UNALIGNED
                old, seen = self._canvas.crop(alignment.x, alignment.y, width, height)
                if (float(np.mean(seen)) < OVERLAP_THRESHOLD.get()
                        or verify_overlap(old, seen, gray) is None):
                    self.last_diagnostic["continuation"] = "verification-failed"
                    return Outcome.UNALIGNED
                self._frame_size = (width, height)
                self._failures = 0
                self.error = None
                return self._place(frame, (alignment.x, alignment.y))
            self._frame_size = (width, height)
            return self._place(frame, (0, 0), source_pose=(0., 0.))

        if self._last_reference is not None:
            static_tried = self._static_evidence is not None and self._static_evidence.preferred is not None
            static_match = static_tried and static_alignment(
                self._canvas, self._last_reference, frame, self._position, evidence=self._static_evidence, gray=gray)
            if cancelled is not None and cancelled():
                return Outcome.SKIPPED
            if static_match:
                if cancelled is not None and cancelled():
                    return Outcome.SKIPPED
                self.last_diagnostic.update(stage="accepted", static_fast_path=True, position=list(self._position))
                self._failures = 0
                if self.error == ERROR_UNALIGNED:
                    self.error = None
                return Outcome.UNCHANGED
            exact = exact_native_position(self._canvas, self._canvas_sources, self._last_reference, frame, self._position)
            if exact is not None:
                if cancelled is not None and cancelled():
                    return Outcome.SKIPPED
                self.last_diagnostic.update(stage="accepted", exact_native_fast_path=True, position=list(exact))
                self._failures = 0
                if self.error == ERROR_UNALIGNED:
                    self.error = None
                if exact == self._position:
                    return Outcome.UNCHANGED
                return self._place(frame, exact, source_pose=tuple(float(value) for value in exact))
            if self._static_evidence is None or self._static_evidence.previous is not self._last_reference:
                self._static_evidence = StaticEvidence(self._canvas, self._last_reference, self._position,
                                                       verification_runner=self._verification_runner)
            static_match = not static_tried and static_alignment(
                self._canvas, self._last_reference, frame, self._position, evidence=self._static_evidence, gray=gray)
            if cancelled is not None and cancelled():
                return Outcome.SKIPPED
            if static_match:
                if cancelled is not None and cancelled():
                    return Outcome.SKIPPED
                self.last_diagnostic.update(stage="accepted", static_fast_path=True, position=list(self._position))
                self._failures = 0
                if self.error == ERROR_UNALIGNED:
                    self.error = None
                return Outcome.UNCHANGED

        # A launcher press/edge gesture can shrink icons while wallpaper stays
        # fixed. Prove this transient before spending the full registration budget;
        # never place scaled pixels or poison the accepted native reference.
        if self._last_gray is not None and is_launcher_deformation(self._last_gray, gray):
            if cancelled is not None and cancelled():
                return Outcome.SKIPPED
            self._velocity = (0, 0)
            self._failures = 0
            if self.error == ERROR_UNALIGNED:
                self.error = None
            self.last_diagnostic.update(stage="waiting-launcher-deformation", deformation_wait=True)
            return Outcome.WAITING

        predicted = (self._position[0] + self._velocity[0], self._position[1] + self._velocity[1])
        evidence = self._estimate_source_pose(gray, image) if len(self._source_anchors) >= 2 else None
        alignment = None
        source_fast = False
        if cancelled is not None and cancelled():
            return Outcome.SKIPPED
        if evidence is not None and evidence.status == "ambiguous":
            self.last_diagnostic["stage"] = "ambiguous"
        else:
            if evidence is not None and evidence.status == "unique":
                proposed = tuple(round(value) for value in evidence.pose)
                old, seen = self._canvas.crop(*proposed, width, height)
                overlap = float(np.mean(seen))
                legal_overlap = overlap >= OVERLAP_THRESHOLD.get() and np.std(old[seen]) >= 3
                score = verify_overlap(old, seen, gray) if legal_overlap else None
                if score is None and legal_overlap:
                    score = self._canvas_sources.verify(old, seen, gray, proposed, evidence.pose)
                    if score is not None:
                        self.last_diagnostic["source_canvas_provenance"] = True
                if score is not None:
                    alignment = Alignment(*proposed, score, overlap)
                    source_fast = True
                    self.last_diagnostic.update(stage="accepted", source_fast_path=True)
            if alignment is None:
                if speculative and len(self._source_anchors) >= 2:
                    # A speculative endpoint is expendable; retain its bridges
                    # for the normal oldest-frame search instead of paying for
                    # exhaustive registration without fast source evidence.
                    self.last_diagnostic.update(stage="speculative-evidence-insufficient",
                                                source_pose_status=evidence.status)
                    return Outcome.UNALIGNED
                alignment = register(self._canvas, gray, predicted, cancelled=cancelled, diagnostic=self.last_diagnostic)
        if (alignment is None and self._last_reference is not None and not speculative
                and self.last_diagnostic.get("stage") == "consensus"):
            source_alignment, source_diagnostic = register_source_frame(
                self._last_reference, gray, self._position, predicted, cancelled=cancelled)
            self.last_diagnostic["adjacent_source_stage"] = source_diagnostic.get("stage")
            # Adjacent rendering phases may round differently from the global
            # source gauge. A verified hypothesis remains a veto even when there
            # are insufficient anchors for a unique multi-anchor estimate.
            if source_alignment is not None and evidence is None:
                evidence = self._estimate_source_pose(gray, image)
            if (source_alignment is not None and evidence is not None
                    and any(max(abs(source_alignment.x - item.pose[0]),
                                abs(source_alignment.y - item.pose[1])) > .55
                            for item in evidence.hypotheses if hasattr(item, "pose"))):
                self.last_diagnostic["adjacent_source_stage"] = "source-pose-conflict"
                source_alignment = None
            if source_alignment is not None:
                alignment = source_alignment
                self.last_diagnostic.update(stage="accepted", adjacent_source_path=True,
                                            position=[alignment.x, alignment.y])
        if cancelled is not None and cancelled():
            return Outcome.SKIPPED
        if alignment is not None and self._last_gray is not None and not source_fast:
            dx, dy = alignment.x - self._position[0], alignment.y - self._position[1]
            left, top = max(0, dx), max(0, dy)
            right, bottom = min(width, width + dx), min(height, height + dy)
            adjacent_overlap = max(0, right - left) * max(0, bottom - top)
            if adjacent_overlap >= width * height * OVERLAP_THRESHOLD.get():
                old = self._last_gray[top:bottom, left:right]
                new = gray[top - dy:bottom - dy, left - dx:right - dx]
                confirmed = verify_overlap(old, np.ones(old.shape, bool), new) is not None
            else:
                # Missing adjacent evidence is not conflicting evidence. A global
                # registration may revisit an old region after the recent native
                # anchors have been evicted. Admit only a fully observed revisit,
                # reverified at native resolution; never extend across an unseen
                # gap or relax an actual adjacent disagreement.
                old, seen = self._canvas.crop(alignment.x, alignment.y, width, height)
                confirmed = bool(seen.all()) and verify_overlap(old, seen, gray) is not None
                if confirmed:
                    self.last_diagnostic["canvas_relocalization"] = True
            if not confirmed:
                self.last_diagnostic["stage"] = "adjacent"
                alignment = None
        source_pose = None
        if self.last_diagnostic.get("stage") != "ambiguous" and self._source_anchors:
            if evidence is None:
                evidence = self._estimate_source_pose(gray, image)
            self.last_diagnostic["source_pose_status"] = evidence.status
            if evidence.status in ("insufficient", "ambiguous"):
                # Preserve bounded numeric provenance for real capture failures;
                # a truncated frame ring cannot reconstruct prior anchor phases.
                self.last_diagnostic["source_anchor_poses"] = [
                    {"index": anchor.index, "pose": list(anchor.pose)}
                    for anchor in self._source_anchors
                ]
                self.last_diagnostic["source_hypotheses"] = [
                    {"index": item.anchor_index, "pose": list(item.pose),
                     "response": item.response, "score": item.score}
                    for item in evidence.hypotheses[:15] if hasattr(item, "anchor_index")
                ]
            if evidence.status == "ambiguous":
                alignment = None
                self.last_diagnostic["stage"] = "ambiguous"
            elif evidence.status == "unique":
                proposed = tuple(round(value) for value in evidence.pose)
                # Existing canvas geometry/texture rejection remains a hard gate.
                # Only render-consensus/adjacent failures may use source pixels
                # independently verified against multiple immutable observations.
                legal_stage = alignment is not None or self.last_diagnostic.get("stage") in ("consensus", "adjacent")
                nearby = alignment is None or max(abs(proposed[i] - (alignment.x, alignment.y)[i]) for i in (0, 1)) <= 1
                old, seen = self._canvas.crop(*proposed, width, height)
                if legal_stage and nearby and np.mean(seen) >= .25 and np.std(old[seen]) >= 3:
                    source_pose = evidence.pose
                    alignment = Alignment(*proposed, min(h.score for h in evidence.hypotheses), float(np.mean(seen)))
                    self.last_diagnostic.update(source_pose=list(source_pose), source_anchor_ids=list(evidence.anchor_ids),
                                                position=list(proposed), source_pose_confirmed=True)
            elif (len(self._source_anchors) == 1 and alignment is not None
                  and len(evidence.hypotheses) == 1):
                pose = evidence.hypotheses[0].pose
                if max(abs(pose[i] - (alignment.x, alignment.y)[i]) for i in (0, 1)) <= .55:
                    source_pose = pose
        if cancelled is not None and cancelled():
            return Outcome.SKIPPED
        if alignment is None:
            # Prediction is only a hint for consecutive accepted motion. Once a
            # frame is rejected, do not keep searching around an old velocity
            # forever while the last accepted reference remains stationary.
            self._velocity = (0, 0)
            # No observable detail is not evidence of a bad capture. Retain the
            # last accepted reference and wait, without guessing blank distance.
            if np.count_nonzero(np.abs(cv2.Laplacian(gray, cv2.CV_32F)) > 8) < 24:
                self.last_diagnostic["stage"] = "waiting-content"
                self._failures = 0
                if self.error == ERROR_UNALIGNED:
                    self.error = None
                return Outcome.WAITING
            # Android edge stretch changes vertical scale even on a tiny drag.
            # Proven same-content deformation is temporary, NOT a placement:
            # retain the native reference, anchors and canvas until it settles.
            if (not speculative and self._last_gray is not None
                    and self.last_diagnostic.get("stage") != "ambiguous"
                    and is_scroll_deformation(self._last_gray, gray)):
                if cancelled is not None and cancelled():
                    return Outcome.SKIPPED
                self.last_diagnostic.update(stage="waiting-deformation", deformation_wait=True)
                self._failures = 0
                if self.error == ERROR_UNALIGNED:
                    self.error = None
                return Outcome.WAITING
            self._failures += 1
            if self._failures >= MAX_FAILURES and self.error is None:
                self.error = ERROR_UNALIGNED
            return Outcome.UNALIGNED
        self._failures = 0
        if self.error == ERROR_UNALIGNED:
            self.error = None
        if abs(alignment.x - self._position[0]) < MIN_SHIFT and abs(alignment.y - self._position[1]) < MIN_SHIFT:
            return Outcome.UNCHANGED
        return self._place(frame, (alignment.x, alignment.y), source_pose=source_pose)

    def _place(self, frame: np.ndarray, position: tuple[int, int], *, source_pose: tuple[float, float] | None = None) -> Outcome:
        try:
            self._canvas.place(frame, position)
        except CanvasLimitError:
            self.error = ERROR_TOO_LARGE
            self._full = True
            return Outcome.SKIPPED
        self._canvas_sources.commit(position, (frame.shape[1], frame.shape[0]), source_pose)
        self._last_gray = to_gray(frame)
        # Continuous source gauge exists only when independently established;
        # never substitute the rounded raster placement for missing evidence.
        self._last_source_pose = source_pose
        self._last_source_index = self.frames if source_pose is not None else None
        self._source_memo.clear()
        self._last_reference = frame.copy()
        self._last_reference.flags.writeable = False
        self._static_evidence = None
        self.last_diagnostic["stage"] = "placed"
        self._velocity = (position[0] - self._position[0], position[1] - self._position[1])
        self._position = position
        self.placed += 1
        if source_pose is not None and (len(self._source_anchors) < 2 or
                max(abs(source_pose[i] - self._source_anchors[-1].pose[i]) for i in (0, 1)) >= 80):
            try:
                # commit_anchor owns the single immutable snapshot + feature
                # extraction; pre-capturing here would perform both twice.
                anchor = SourceAnchor(self.frames, self._last_gray, source_pose)
                committed = commit_anchor(self._source_anchors, anchor)
                if committed.status == "committed":
                    self._source_anchors = committed.anchors
            except ValueError:
                self.last_diagnostic["source_anchor_status"] = "budget"
        return Outcome.PLACED


__all__ = ["ERROR_TOO_LARGE", "ERROR_UNALIGNED", "MAX_FAILURES", "MIN_FRAME_SIDE", "Outcome", "Stitcher"]
