"""
Self-contained CPU line-drawing extraction engine using ONNX Runtime.

Ports mdia's painting-guide pipeline to ONNX + OpenCV with zero PyTorch
dependency so it runs cheaply and fast on Fly.io CPU machines (and locally):

  1. TEED (ONNX, 248 KB)                             -> clean painterly edge probabilities (~0.25s)
  2. Grounding DINO Tiny (FP16 multi-phrase, ~364MB) -> open-vocabulary multi-subject boxes (~4-5s)
  3. OpenCV GrabCut + feathered soft mask            -> smooth foreground subject isolation (~60-200ms)
  4. OpenCV + scikit-image                           -> area filter, crisp stroke tightening, optional 1px thin

Two-level LRU caching:
  - Per-image cache stores the denoised TEED edge map (never recomputed when tweaking
    prompts or sliders).
  - Per-(image, prompt) cache stores the soft subject mask so tweaking Edge sensitivity,
    Shape focus, or Thin lines completes in ~20-80ms.
  - Leaving subject_prompt blank skips Grounding DINO entirely (~0.25s total).
"""

from __future__ import annotations

import gc
import hashlib
import io
import os
import threading
from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import cv2
import numpy as np
import onnxruntime as ort
from huggingface_hub import hf_hub_download
from PIL import Image, ImageOps
from skimage.morphology import skeletonize
from tokenizers import Tokenizer

# Suppress noisy non-fatal constant-folding warnings from FP16 CPU kernels
ort.set_default_logger_severity(3)

DEFAULT_SUBJECT_PROMPT = ""

MIN_WORKING_DIM = 768
MAX_WORKING_DIM = 1024
TEED_MAX_DIM = 896
GDINO_SIZE = 800
GRABCUT_MAX_DIM = 320
MAX_DETECTED_BOXES = 24

IMAGENET_MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32).reshape(1, 1, 3)
IMAGENET_STD = np.array([0.229, 0.224, 0.225], dtype=np.float32).reshape(1, 1, 3)
TEED_BGR_MEAN = np.array([104.007, 116.669, 122.679], dtype=np.float32).reshape(1, 1, 3)

# CardAnvilModels/grounding-dino-tiny-ONNX rebuilds Grounding DINO's 2D text self-attention
# mask cleanly in ONNX so dot-separated multi-phrase prompts ("path . people . trees . windows")
# score every phrase instead of only the first.
MODEL_SPECS: list[tuple[str, str, str]] = [
    ("Shaboomi/teed-onnx", "teed.onnx", "teed"),
    ("CardAnvilModels/grounding-dino-tiny-ONNX", "onnx/model_fp16.onnx", "gdino"),
    ("CardAnvilModels/grounding-dino-tiny-ONNX", "tokenizer.json", "gdino"),
]


def _sigmoid(x: np.ndarray) -> np.ndarray:
    return 1.0 / (1.0 + np.exp(-np.clip(x, -60.0, 60.0)))


def _nms_boxes(
    boxes: np.ndarray, scores: np.ndarray, iou_threshold: float = 0.65
) -> tuple[np.ndarray, np.ndarray]:
    """Greedy IoU non-maximum suppression on (N, 4) xyxy boxes."""
    if len(boxes) == 0:
        return boxes, scores
    order = np.argsort(-scores)
    keep: list[int] = []
    while len(order) > 0:
        i = int(order[0])
        keep.append(i)
        if len(order) == 1:
            break
        rest = order[1:]
        xx1 = np.maximum(boxes[i, 0], boxes[rest, 0])
        yy1 = np.maximum(boxes[i, 1], boxes[rest, 1])
        xx2 = np.minimum(boxes[i, 2], boxes[rest, 2])
        yy2 = np.minimum(boxes[i, 3], boxes[rest, 3])
        inter = np.maximum(0.0, xx2 - xx1) * np.maximum(0.0, yy2 - yy1)
        area_i = max(0.0, float((boxes[i, 2] - boxes[i, 0]) * (boxes[i, 3] - boxes[i, 1])))
        area_r = np.maximum(0.0, (boxes[rest, 2] - boxes[rest, 0]) * (boxes[rest, 3] - boxes[rest, 1]))
        iou = inter / (area_i + area_r - inter + 1e-6)
        order = rest[iou < iou_threshold]
    return boxes[keep], scores[keep]


def _make_ort_session(model_path: Path) -> ort.InferenceSession:
    opts = ort.SessionOptions()
    opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    # Avoid greedy arena over-allocation on Fly.io memory-constrained containers
    opts.enable_cpu_mem_arena = False
    opts.enable_mem_pattern = False
    cpu_count = os.cpu_count() or 2
    opts.intra_op_num_threads = min(4, cpu_count)
    opts.inter_op_num_threads = 1
    return ort.InferenceSession(str(model_path), sess_options=opts, providers=["CPUExecutionProvider"])


def ensure_models_downloaded(models_dir: Path) -> dict[str, Path]:
    """Download required ONNX weights & tokenizer into models_dir if not already present."""
    models_dir.mkdir(parents=True, exist_ok=True)
    resolved: dict[str, Path] = {}
    for repo_id, filename, subdir in MODEL_SPECS:
        target = models_dir / subdir / filename
        if not target.is_file():
            downloaded = hf_hub_download(
                repo_id=repo_id,
                filename=filename,
                local_dir=str(models_dir / subdir),
            )
            target = Path(downloaded)
        key = f"{subdir}/{Path(filename).name}"
        resolved[key] = target
    return resolved


@dataclass
class _CachedImageEdges:
    rgb: np.ndarray     # uint8 (H, W, 3)
    closed: np.ndarray  # uint8 (H, W), denoised + morphologically closed TEED edges (0..255)


@dataclass
class _CachedMask:
    mask: np.ndarray | None  # uint8 (H, W) 0/255 or None for full image
    box_count: int


class LineDrawingEngine:
    """Thread-safe lazy-loaded ONNX Runtime line-drawing extractor with two-level LRU cache."""

    def __init__(self, models_dir: Path, cache_size: int = 12) -> None:
        self.models_dir = models_dir
        self._cache_size = cache_size
        self._load_lock = threading.Lock()
        self._infer_lock = threading.Lock()
        self._image_cache: OrderedDict[str, _CachedImageEdges] = OrderedDict()
        self._mask_cache: OrderedDict[tuple[str, str], _CachedMask] = OrderedDict()

        self._teed: ort.InferenceSession | None = None
        self._gdino: ort.InferenceSession | None = None
        self._gdino_tokenizer: Any = None
        self._paths: dict[str, Path] | None = None

    def _ensure_paths(self) -> dict[str, Path]:
        if self._paths is None:
            self._paths = ensure_models_downloaded(self.models_dir)
        return self._paths

    def _get_teed(self) -> ort.InferenceSession:
        with self._load_lock:
            if self._teed is None:
                paths = self._ensure_paths()
                self._teed = _make_ort_session(paths["teed/teed.onnx"])
            return self._teed

    def _get_gdino(self) -> tuple[ort.InferenceSession, Any]:
        with self._load_lock:
            if self._gdino is None or self._gdino_tokenizer is None:
                paths = self._ensure_paths()
                tok = Tokenizer.from_file(str(paths["gdino/tokenizer.json"]))
                if hasattr(tok, "compile"):
                    tok = tok.compile()
                self._gdino_tokenizer = tok
                self._gdino = _make_ort_session(paths["gdino/model_fp16.onnx"])
            return self._gdino, self._gdino_tokenizer

    # ----- Stage 1: TEED painterly edge extraction -----

    def _compute_closed_edges(self, rgb: np.ndarray) -> np.ndarray:
        """Edge-preserving smooth, run TEED ONNX, percentile normalize to 0-255, and denoise."""
        orig_h, orig_w = rgb.shape[:2]

        # Bilateral smoothing flattens canvas/impasto brushwork while keeping structural edges sharp
        smoothed = cv2.bilateralFilter(rgb, d=7, sigmaColor=42, sigmaSpace=42)

        scale = min(1.0, TEED_MAX_DIM / float(max(orig_h, orig_w)))
        tw = max(16, int(round(orig_w * scale)))
        th = max(16, int(round(orig_h * scale)))
        small = (
            cv2.resize(smoothed, (tw, th), interpolation=cv2.INTER_AREA)
            if scale < 1.0
            else smoothed
        )

        # TEED requires height & width divisible by 8
        pad_h = (8 - (th % 8)) % 8
        pad_w = (8 - (tw % 8)) % 8
        if pad_h or pad_w:
            small = cv2.copyMakeBorder(small, 0, pad_h, 0, pad_w, cv2.BORDER_REFLECT_101)

        bgr = small[:, :, ::-1].astype(np.float32) - TEED_BGR_MEAN
        inp = np.transpose(bgr, (2, 0, 1))[None, ...].astype(np.float32)

        teed = self._get_teed()
        (edge_prob,) = teed.run(["edges"], {"image": inp})
        prob = edge_prob[0, 0, :th, :tw]

        # Percentile normalization suppresses TEED's ~0.43 background floor without letting
        # single hot pixels crush legitimate structural lines.
        p_lo = float(np.percentile(prob, 5.0))
        p_hi = float(np.percentile(prob, 99.8))
        norm = np.clip((prob - p_lo) / (p_hi - p_lo + 1e-6), 0.0, 1.0)
        edges_u8 = (norm * 255.0).astype(np.uint8)
        if edges_u8.shape[:2] != (orig_h, orig_w):
            edges_u8 = cv2.resize(edges_u8, (orig_w, orig_h), interpolation=cv2.INTER_LINEAR)

        # Light denoise only (avoid heavy morphological closing that fuses fine branches into blobs)
        return cv2.fastNlMeansDenoising(edges_u8, h=8)

    # ----- Stage 2: Grounding DINO Tiny multi-phrase subject detection -----

    @staticmethod
    def _normalize_prompt(prompt: str) -> str:
        clean = " ".join(prompt.strip().lower().split())
        if not clean:
            return ""
        parts = [p.strip(" .") for p in clean.split(".") if p.strip(" .")]
        if not parts:
            return ""
        return " . ".join(parts) + " ."

    def detect_subject(
        self,
        rgb: np.ndarray,
        subject_prompt: str,
        box_threshold: float = 0.26,
    ) -> np.ndarray:
        """Return (N, 4) float32 bounding boxes [x1, y1, x2, y2] in rgb pixel coordinates."""
        norm_prompt = self._normalize_prompt(subject_prompt)
        if not norm_prompt:
            return np.empty((0, 4), dtype=np.float32)

        sess, tokenizer = self._get_gdino()
        orig_h, orig_w = rgb.shape[:2]

        resized = cv2.resize(rgb, (GDINO_SIZE, GDINO_SIZE), interpolation=cv2.INTER_LINEAR)
        arr = (resized.astype(np.float32) / 255.0 - IMAGENET_MEAN) / IMAGENET_STD
        pixel_values = np.transpose(arr, (2, 0, 1))[None, ...].astype(np.float32)
        pixel_mask = np.ones((1, GDINO_SIZE, GDINO_SIZE), dtype=np.int64)

        enc = tokenizer.encode(norm_prompt)
        input_ids = np.array([enc.ids], dtype=np.int64)
        attention_mask = np.array([enc.attention_mask], dtype=np.int64)
        token_type_ids = np.array([enc.type_ids], dtype=np.int64)

        logits, pred_boxes = sess.run(
            ["logits", "pred_boxes"],
            {
                "pixel_values": pixel_values,
                "pixel_mask": pixel_mask,
                "input_ids": input_ids,
                "attention_mask": attention_mask,
                "token_type_ids": token_type_ids,
            },
        )
        gc.collect()

        seq_len = input_ids.shape[1]
        probs = _sigmoid(logits[0, :, :seq_len])
        # Map each valid token to its dot-separated phrase index so NMS deduplicates
        # within the same subject phrase without letting 'trees' suppress 'buildings'.
        phrase_of_tok = np.full(seq_len, -1, dtype=np.int32)
        phrase_idx = 0
        for idx_t, tid in enumerate(enc.ids):
            if tid in (0, 101, 102):
                continue
            if tid == 1012:  # '.'
                phrase_idx += 1
                continue
            phrase_of_tok[idx_t] = phrase_idx

        valid_tok = phrase_of_tok >= 0
        if not valid_tok.any():
            return np.empty((0, 4), dtype=np.float32)

        masked_probs = np.where(valid_tok[None, :], probs, -1.0)
        best_tok_idx = masked_probs.argmax(axis=-1)
        scores = masked_probs[np.arange(masked_probs.shape[0]), best_tok_idx]
        keep = scores >= box_threshold
        if not keep.any():
            return np.empty((0, 4), dtype=np.float32)

        kept_scores = scores[keep]
        kept_phrases = phrase_of_tok[best_tok_idx[keep]]
        kept_boxes = pred_boxes[0][keep]

        cx = kept_boxes[:, 0] * orig_w
        cy = kept_boxes[:, 1] * orig_h
        bw = kept_boxes[:, 2] * orig_w
        bh = kept_boxes[:, 3] * orig_h

        x1 = np.clip(cx - bw / 2.0, 0.0, orig_w)
        y1 = np.clip(cy - bh / 2.0, 0.0, orig_h)
        x2 = np.clip(cx + bw / 2.0, 0.0, orig_w)
        y2 = np.clip(cy + bh / 2.0, 0.0, orig_h)
        xyxy = np.stack([x1, y1, x2, y2], axis=-1).astype(np.float32)

        # Per-phrase NMS first (IoU 0.65), then only collapse near-identical cross-phrase duplicates (IoU 0.88)
        per_phrase_boxes: list[np.ndarray] = []
        per_phrase_scores: list[np.ndarray] = []
        for p_id in np.unique(kept_phrases):
            sel = kept_phrases == p_id
            b_p, s_p = _nms_boxes(xyxy[sel], kept_scores[sel], iou_threshold=0.65)
            if len(b_p):
                per_phrase_boxes.append(b_p)
                per_phrase_scores.append(s_p)
        if not per_phrase_boxes:
            return np.empty((0, 4), dtype=np.float32)
        merged_boxes = np.concatenate(per_phrase_boxes, axis=0)
        merged_scores = np.concatenate(per_phrase_scores, axis=0)
        dedup_boxes, _ = _nms_boxes(merged_boxes, merged_scores, iou_threshold=0.88)
        return dedup_boxes[:MAX_DETECTED_BOXES]

    # ----- Stage 3: Soft feathered GrabCut foreground mask from detected boxes -----

    @staticmethod
    def segment_boxes_grabcut(rgb: np.ndarray, boxes: np.ndarray) -> np.ndarray | None:
        """Build a soft feathered mask (0..255 uint8) for detected boxes (~60-200ms, ~0 extra RAM)."""
        if len(boxes) == 0:
            return None

        h, w = rgb.shape[:2]

        # If any single subject spans nearly the entire frame, avoid chopping corners with a mask.
        areas = (boxes[:, 2] - boxes[:, 0]) * (boxes[:, 3] - boxes[:, 1])
        if float(areas.max()) > 0.78 * w * h:
            return None

        scale = min(1.0, GRABCUT_MAX_DIM / float(max(h, w)))
        sw = max(32, int(round(w * scale)))
        sh = max(32, int(round(h * scale)))
        small = cv2.resize(rgb, (sw, sh), interpolation=cv2.INTER_AREA)

        # If the combined union of all detected subjects already covers almost the entire painting
        # (e.g. 'trees . buildings . people . windows' across a full streetscape), return full-scene edges.
        union_check = np.zeros((sh, sw), dtype=np.uint8)
        for box in boxes:
            ux1 = max(0, int(round(box[0] * scale)))
            uy1 = max(0, int(round(box[1] * scale)))
            ux2 = min(sw, int(round(box[2] * scale)))
            uy2 = min(sh, int(round(box[3] * scale)))
            if ux2 > ux1 and uy2 > uy1:
                union_check[uy1:uy2, ux1:ux2] = 255
        if float((union_check > 0).mean()) > 0.76:
            return None

        combined = np.zeros((sh, sw), dtype=np.uint8)
        for box in boxes:
            # Pad box slightly (~5%) so outer contours (spire tips, hair, window frames) stay intact
            bw = box[2] - box[0]
            bh = box[3] - box[1]
            pad_x = bw * 0.05
            pad_y = bh * 0.05
            x1 = max(1, int(round((box[0] - pad_x) * scale)))
            y1 = max(1, int(round((box[1] - pad_y) * scale)))
            x2 = min(sw - 2, int(round((box[2] + pad_x) * scale)))
            y2 = min(sh - 2, int(round((box[3] + pad_y) * scale)))
            rw = x2 - x1
            rh = y2 - y1
            if rw < 4 or rh < 4:
                continue

            # Small localized features (windows, distant figures): soft ellipse avoids hard box cuts
            if rw < 24 or rh < 24:
                cv2.ellipse(
                    combined,
                    ((x1 + x2) // 2, (y1 + y2) // 2),
                    (max(2, rw // 2 + 2), max(2, rh // 2 + 2)),
                    0,
                    0,
                    360,
                    255,
                    -1,
                )
                continue

            # Large or edge-spanning boxes (expansive trees, rows of buildings, streets) lack a clean
            # surrounding background ring for GrabCut and frequently collapse onto a single colour swatch.
            # Keep the full feathered box region instead of letting GrabCut carve holes in the subject.
            box_area_frac = (rw * rh) / float(sw * sh)
            edges_touched = int(x1 <= 2) + int(y1 <= 2) + int(x2 >= sw - 3) + int(y2 >= sh - 3)
            if box_area_frac > 0.30 or edges_touched >= 3:
                cv2.rectangle(combined, (x1, y1), (x2, y2), 255, -1)
                continue

            gc_mask = np.zeros((sh, sw), dtype=np.uint8)
            bgd = np.zeros((1, 65), dtype=np.float64)
            fgd = np.zeros((1, 65), dtype=np.float64)
            try:
                cv2.grabCut(small, gc_mask, (x1, y1, rw, rh), bgd, fgd, 3, cv2.GC_INIT_WITH_RECT)
                fg = np.where((gc_mask == cv2.GC_FGD) | (gc_mask == cv2.GC_PR_FGD), 255, 0).astype(
                    np.uint8
                )
                # Guard against GrabCut collapsing on dappled/painterly textures (<25% of box kept)
                if int((fg > 0).sum()) >= 0.25 * rw * rh:
                    combined = cv2.bitwise_or(combined, fg)
                else:
                    cv2.ellipse(
                        combined,
                        ((x1 + x2) // 2, (y1 + y2) // 2),
                        (rw // 2, rh // 2),
                        0,
                        0,
                        360,
                        255,
                        -1,
                    )
            except cv2.error:
                cv2.ellipse(
                    combined,
                    ((x1 + x2) // 2, (y1 + y2) // 2),
                    (rw // 2, rh // 2),
                    0,
                    0,
                    360,
                    255,
                    -1,
                )

        if int(combined.sum()) == 0:
            return None

        # Dilate gently so subject silhouettes stay complete, then feather softly so lines
        # taper cleanly instead of getting guillotined at a straight box boundary.
        combined = cv2.dilate(combined, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9)))
        soft = cv2.GaussianBlur(combined, (15, 15), sigmaX=5.0)
        return cv2.resize(soft, (w, h), interpolation=cv2.INTER_LINEAR)

    # ----- Stage 4: Soft-masked threshold + shape filter + crisp stroke tightening -----

    @staticmethod
    def cleanup_edges(
        closed: np.ndarray,
        mask: np.ndarray | None,
        *,
        edge_threshold: int = 80,
        feature_focus: int = 40,
        thin_lines: bool = False,
    ) -> np.ndarray:
        if mask is not None:
            within = np.clip(
                closed.astype(np.float32) * (mask.astype(np.float32) / 255.0), 0.0, 255.0
            ).astype(np.uint8)
        else:
            within = closed

        # Map UI slider intuitively without producing blobby clumps even at Edge 95-100:
        #   0 ("Strong edges only") -> high cutoff (220)
        #  80 (default)             -> crisp structural cutoff (116)
        # 100 ("All edges")         -> rich detail cutoff (90)
        cutoff = int(np.clip(220 - edge_threshold * 1.3, 85, 230))
        _, binary = cv2.threshold(within, cutoff, 255, cv2.THRESH_BINARY)

        # Area filter scaled to image resolution: 0 = keep small details, 100 = big shapes only
        h, w = within.shape[:2]
        area_scale = (h * w) / float(768 * 576)
        min_area = int(round(feature_focus * 14 * area_scale))

        if min_area > 1:
            num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(binary)
            filtered = np.zeros_like(binary)
            for i in range(1, num_labels):
                if stats[i, cv2.CC_STAT_AREA] >= min_area:
                    filtered[labels == i] = 255
        else:
            filtered = binary

        if not int(filtered.any()):
            return filtered

        if thin_lines:
            skeleton = skeletonize(filtered > 0)
            return (skeleton * 255).astype(np.uint8)

        # Tighten broad TEED ridges to crisp 1-2px pen strokes while preserving connectivity
        # along delicate 1px branches via skeleton union.
        eroded = cv2.erode(
            filtered, cv2.getStructuringElement(cv2.MORPH_CROSS, (3, 3)), iterations=1
        )
        skeleton = (skeletonize(filtered > 0) * 255).astype(np.uint8)
        return cv2.bitwise_or(eroded, skeleton)

    # ----- Public Entrypoint -----

    def generate(
        self,
        image_bytes: bytes,
        *,
        edge_threshold: int = 80,
        feature_focus: int = 40,
        subject_prompt: str = DEFAULT_SUBJECT_PROMPT,
        thin_lines: bool = False,
        on_progress: Any = None,
    ) -> tuple[bytes, dict[str, Any]]:
        """Run pipeline (with two-level caching) and return (png_bytes, meta)."""
        norm_prompt = self._normalize_prompt(subject_prompt)
        img_hash = hashlib.sha256(image_bytes).hexdigest()[:24]
        mask_key = (img_hash, norm_prompt)

        cache_hit = False
        with self._infer_lock:
            # 1. Image + TEED edge map (cached per image)
            img_entry = self._image_cache.get(img_hash)
            image_cached = img_entry is not None
            if img_entry is not None:
                self._image_cache.move_to_end(img_hash)
                if on_progress:
                    on_progress(35, "Reusing cached edge map…")
            else:
                if on_progress:
                    on_progress(15, "Decoding & preparing artwork…")
                pil_img = ImageOps.exif_transpose(Image.open(io.BytesIO(image_bytes))).convert("RGB")
                w, h = pil_img.size
                longest = max(w, h)
                if longest > MAX_WORKING_DIM:
                    scale = MAX_WORKING_DIM / float(longest)
                    pil_img = pil_img.resize(
                        (max(16, int(round(w * scale))), max(16, int(round(h * scale)))),
                        Image.Resampling.LANCZOS,
                    )
                elif longest < MIN_WORKING_DIM:
                    # Gently upscale small paintings so TEED extracts crisp fine lines, not blobs
                    scale = MIN_WORKING_DIM / float(longest)
                    pil_img = pil_img.resize(
                        (max(16, int(round(w * scale))), max(16, int(round(h * scale)))),
                        Image.Resampling.LANCZOS,
                    )
                rgb = np.array(pil_img, dtype=np.uint8)
                if on_progress:
                    on_progress(38, "Extracting painterly edge map (TEED)…")
                closed = self._compute_closed_edges(rgb)
                img_entry = _CachedImageEdges(rgb=rgb, closed=closed)
                self._image_cache[img_hash] = img_entry
                while len(self._image_cache) > self._cache_size:
                    self._image_cache.popitem(last=False)

            # 2. Subject mask (cached per image + prompt; skipped when prompt is blank)
            if not norm_prompt:
                mask_entry = _CachedMask(mask=None, box_count=0)
                cache_hit = image_cached
            else:
                mask_entry = self._mask_cache.get(mask_key)
                if mask_entry is not None:
                    self._mask_cache.move_to_end(mask_key)
                    cache_hit = True
                    if on_progress:
                        on_progress(68, "Reusing cached subject mask…")
                else:
                    if on_progress:
                        on_progress(62, "Detecting requested subjects…")
                    boxes = self.detect_subject(img_entry.rgb, norm_prompt)
                    mask = self.segment_boxes_grabcut(img_entry.rgb, boxes)
                    mask_entry = _CachedMask(mask=mask, box_count=len(boxes))
                    self._mask_cache[mask_key] = mask_entry
                    while len(self._mask_cache) > self._cache_size * 2:
                        self._mask_cache.popitem(last=False)

        if on_progress:
            on_progress(86, "Refining & thinning construction lines…" if thin_lines else "Cleaning construction lines…")
        filtered = self.cleanup_edges(
            img_entry.closed,
            mask_entry.mask,
            edge_threshold=edge_threshold,
            feature_focus=feature_focus,
            thin_lines=thin_lines,
        )
        if on_progress:
            on_progress(96, "Encoding line drawing PNG…")
        png_bytes = self._encode_black_on_white_png(filtered)
        return png_bytes, {
            "cache_hit": cache_hit,
            "box_count": mask_entry.box_count,
            "used_mask": mask_entry.mask is not None,
        }

    def get_cached_context(
        self,
        image_bytes: bytes,
        *,
        subject_prompt: str = "",
        on_progress: Any = None,
    ) -> tuple[np.ndarray, np.ndarray, np.ndarray | None]:
        """Return (working_rgb, teed_edges_u8, soft_subject_mask_or_None), reusing LRU caches."""
        norm_prompt = self._normalize_prompt(subject_prompt)
        img_hash = hashlib.sha256(image_bytes).hexdigest()[:24]
        mask_key = (img_hash, norm_prompt)

        with self._infer_lock:
            img_entry = self._image_cache.get(img_hash)
            if img_entry is not None:
                self._image_cache.move_to_end(img_hash)
            else:
                if on_progress:
                    on_progress(14, "Decoding artwork & extracting edges…")
                pil_img = ImageOps.exif_transpose(Image.open(io.BytesIO(image_bytes))).convert("RGB")
                w, h = pil_img.size
                longest = max(w, h)
                if longest > MAX_WORKING_DIM:
                    scale = MAX_WORKING_DIM / float(longest)
                    pil_img = pil_img.resize(
                        (max(16, int(round(w * scale))), max(16, int(round(h * scale)))),
                        Image.Resampling.LANCZOS,
                    )
                elif longest < MIN_WORKING_DIM:
                    scale = MIN_WORKING_DIM / float(longest)
                    pil_img = pil_img.resize(
                        (max(16, int(round(w * scale))), max(16, int(round(h * scale)))),
                        Image.Resampling.LANCZOS,
                    )
                rgb = np.array(pil_img, dtype=np.uint8)
                closed = self._compute_closed_edges(rgb)
                img_entry = _CachedImageEdges(rgb=rgb, closed=closed)
                self._image_cache[img_hash] = img_entry
                while len(self._image_cache) > self._cache_size:
                    self._image_cache.popitem(last=False)

            if not norm_prompt:
                soft_mask = None
            else:
                mask_entry = self._mask_cache.get(mask_key)
                if mask_entry is not None:
                    self._mask_cache.move_to_end(mask_key)
                    soft_mask = mask_entry.mask
                else:
                    if on_progress:
                        on_progress(22, "Detecting subject boundaries…")
                    boxes = self.detect_subject(img_entry.rgb, norm_prompt)
                    soft_mask = self.segment_boxes_grabcut(img_entry.rgb, boxes)
                    self._mask_cache[mask_key] = _CachedMask(mask=soft_mask, box_count=len(boxes))
                    while len(self._mask_cache) > self._cache_size * 2:
                        self._mask_cache.popitem(last=False)

        return img_entry.rgb, img_entry.closed, soft_mask

    @staticmethod
    def _encode_black_on_white_png(binary_white_edges: np.ndarray) -> bytes:
        black_on_white = cv2.bitwise_not(binary_white_edges)
        buf = io.BytesIO()
        Image.fromarray(black_on_white).save(buf, format="PNG", optimize=True)
        return buf.getvalue()


_ENGINE_LOCK = threading.Lock()
_ENGINE_INSTANCE: LineDrawingEngine | None = None


def get_line_drawing_engine(models_dir: Path) -> LineDrawingEngine:
    global _ENGINE_INSTANCE
    with _ENGINE_LOCK:
        if _ENGINE_INSTANCE is None or _ENGINE_INSTANCE.models_dir != models_dir:
            _ENGINE_INSTANCE = LineDrawingEngine(models_dir=models_dir)
        return _ENGINE_INSTANCE


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(
        description="Pre-download ONNX models for Art Studio line drawing."
    )
    parser.add_argument("--download", action="store_true", help="Download all required ONNX models.")
    parser.add_argument(
        "--models-dir",
        type=Path,
        default=Path(os.environ.get("LINE_DRAWING_MODELS_DIR", "data/models")),
        help="Target directory for ONNX models.",
    )
    args = parser.parse_args()
    if args.download:
        paths = ensure_models_downloaded(args.models_dir)
        for k, v in paths.items():
            print(f"Ready: {k} -> {v} ({v.stat().st_size / (1024 * 1024):.2f} MB)")
