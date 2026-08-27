"""自研深度视频 job 编排（简单契约：输入原始视频 → 输出灰度深度视频）:

  1. ffmpeg 抽帧（供模型前向，内部参数不对外暴露）
  2. 运行自研 depth_video.py：直接加载 Depth-Anything-3 模型 → 逐 chunk 前向 →
     逐帧 depth 归一化为灰度，输出原始灰度字节文件（不再使用官方 DA3-Streaming 流程）
  3. ffmpeg 把灰度帧编码为 output.mp4（灰度深度视频，帧率=抽帧帧率，时长与输入一致）
  4. 写 job meta.json 并清理中间数据

输出模式：depth_video（默认，灰度深度视频）| original（全彩原视频重编码，旧契约）。
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, Optional

from video_utils import (
    CancelledError,
    check_ffmpeg,
    extract_frames,
    probe,
    reencode_video,
    run_cmd,
)

# ---------------------------------------------------------------------------
# exceptions
# ---------------------------------------------------------------------------
class JobCancelled(Exception):
    pass


class JobFailed(RuntimeError):
    pass


class _CancelGuard:
    """Maps video_utils.CancelledError onto JobCancelled."""

    @staticmethod
    def call(fn, *a, **k):
        try:
            return fn(*a, **k)
        except CancelledError as e:
            raise JobCancelled(str(e)) from e


# ---------------------------------------------------------------------------
# config helpers
# ---------------------------------------------------------------------------
SERVICE_DIR = Path(__file__).resolve().parent
DEFAULT_REPO_ROOT = SERVICE_DIR.parent / "Depth-Anything-3"
DEPTH_SCRIPT = SERVICE_DIR / "depth_video.py"          # 自研深度视频驱动

_PROGRESS_RE = re.compile(r"\[Progress\]:\s*(\d+)\s*/\s*(\d+)")


def build_cfg(raw: Optional[dict] = None, env: Optional[dict] = None) -> dict:
    """Normalise the raw service config into the resolved cfg used by run_job."""
    raw = raw or {}
    env = env or os.environ

    da3 = raw.get("da3", {}) or {}
    video = raw.get("video", {}) or {}
    render = raw.get("render", {}) or {}     # 兼容旧配置位置
    cleanup = raw.get("cleanup", {}) or {}

    repo_root = Path(
        da3.get("repo_root") or env.get("DA3_REPO_ROOT", str(DEFAULT_REPO_ROOT))
    ).expanduser().resolve()
    weights_dir = Path(
        (da3.get("weights_dir") or env.get("DA3_WEIGHTS_DIR"))
        or str(repo_root / "weights")     # 兜底：仓库根/weights（官方 streaming 已删除）
    ).resolve()

    server = raw.get("server", {}) or {}
    jobs_root = Path(
        server.get("jobs_root")
        or env.get("DA3_JOBS_ROOT")
        or str(SERVICE_DIR.parent / "var" / "jobs")
    ).expanduser().resolve()

    def _int(v, dflt):
        return dflt if v is None else int(v)

    def _bool(v, dflt):
        return dflt if v is None else bool(v)

    # ---- GPU 解析：支持 6 / "cuda:6" / "6,7" / [6,7] ----
    def _norm_gpu(v):
        if v is None:
            return None
        if isinstance(v, (list, tuple)):
            return [int(x) for x in v]
        s = str(v).strip()
        if s.lower().startswith("cuda:"):
            s = s[len("cuda:"):]
        parts = [p.strip() for p in s.split(",") if p.strip()]
        if not parts:
            return None
        try:
            return [int(p) for p in parts]
        except ValueError:
            return None

    gpu_val = (da3.get("gpu_id") or env.get("DA3_GPU_ID") or env.get("CUDA_VISIBLE_DEVICES") or "0")
    gpu_ids = _norm_gpu(gpu_val) or [0]

    return {
        "paths": {"jobs_root": str(jobs_root)},
        "da3": {
            "repo_root": str(repo_root),
            "weights_dir": str(weights_dir),
            "script": str(DEPTH_SCRIPT),
            "gpu_ids": gpu_ids,
            "gpu_id": gpu_ids[0],          # worker 调度时按可分配池给每个任务真正指定物理卡
            "chunk_size": _int(da3.get("chunk_size"), 16),   # 模型前向批量（控显存）
            "preload_on_start": _bool(da3.get("preload_on_start"), True),
        },
        "video": {
            "input_fps": video.get("input_fps"),
            "max_fps": _int(video.get("max_fps"), 10),
            "extract_scale": _int(video.get("extract_scale"), 640),
            "extract_quality": _int(video.get("extract_quality"), 2),
            # 输出模式：depth_video（默认，灰度深度视频）| original（全彩原视频重编码，旧契约）
            "output_mode": str(video.get("output_mode") or render.get("output_mode") or "depth_video"),
            "video_crf": _int(video.get("video_crf", render.get("video_crf")), 18),
            "video_preset": str(video.get("video_preset") or render.get("video_preset") or "medium"),
        },
        "cleanup": {
            "keep_image_frames": _bool(cleanup.get("keep_image_frames"), False),
            "keep_da3_results": _bool(cleanup.get("keep_da3_results"), True),
        },
    }


# ---------------------------------------------------------------------------
# per-job workspace
# ---------------------------------------------------------------------------
class JobWorkspace:
    def __init__(self, jobs_root: str, job_id: str, input_name: str):
        self.root = Path(jobs_root) / job_id
        self.input_dir = self.root / "input"
        self.images_dir = self.root / "images"
        self.da3_out = self.root / "da3"
        self.output_dir = self.root / "output"
        for d in (self.input_dir, self.images_dir, self.da3_out, self.output_dir):
            d.mkdir(parents=True, exist_ok=True)
        self.input_video = self.input_dir / input_name

    def cleanup_temp(self, cfg: dict) -> None:
        if not cfg["cleanup"]["keep_image_frames"]:
            shutil.rmtree(self.images_dir, ignore_errors=True)

    def remove_all(self) -> None:
        shutil.rmtree(self.root, ignore_errors=True)


# ---------------------------------------------------------------------------
# depth pipeline (self-implemented)
# ---------------------------------------------------------------------------
_DEPTH_REQUIRED = ("model.safetensors", "config.json")


def _resolve_depth_weights(cfg: dict, ws: JobWorkspace, log) -> None:
    """校验自研驱动需要的权重文件（Depth-Anything-3 权重目录）。"""
    wd = Path(cfg["da3"]["weights_dir"])
    missing = [f for f in _DEPTH_REQUIRED if not (wd / f).is_file()]
    if missing:
        raise JobFailed(
            "Missing depth weights under "
            + f"{wd}: " + ", ".join(missing)
            + " (needs model.safetensors + config.json, see depth_anything_3 download)"
        )
    log(f"depth weights ok -> {wd}")


def _run_depth_video(cfg: dict, ws: JobWorkspace, on_progress, log, cancel_event) -> dict:
    """运行自研 depth_video.py：逐 chunk 前向 → 灰度原始字节 + info。"""
    _resolve_depth_weights(cfg, ws, log)

    script = Path(cfg["da3"]["script"])
    out_raw = ws.da3_out / "depth.raw"
    out_info = ws.da3_out / "depth_info.json"
    cmd = [
        sys.executable,
        str(script),
        "--image_dir", str(ws.images_dir),
        "--weights_dir", str(cfg["da3"]["weights_dir"]),
        "--out_raw", str(out_raw),
        "--out_info", str(out_info),
        "--chunk", str(cfg["da3"]["chunk_size"]),
        "--gpu", str(cfg["da3"]["gpu_id"]),
        "--repo_root", str(cfg["da3"]["repo_root"]),
    ]
    env = os.environ.copy()
    env["CUDA_VISIBLE_DEVICES"] = str(cfg["da3"]["gpu_id"])
    log("$ " + " ".join(cmd))
    log(f"(cwd={script.parent}, CUDA_VISIBLE_DEVICES={cfg['da3']['gpu_id']})")

    on_progress("depth", 5, "starting depth estimation...")
    proc = subprocess.Popen(
        cmd,
        cwd=str(script.parent),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
    )

    def _monitor():
        while proc.poll() is None:
            if cancel_event is not None and cancel_event.is_set():
                try:
                    proc.kill()
                except Exception:
                    pass
                break
            time.sleep(0.1)

    mt = threading.Thread(target=_monitor, daemon=True)
    mt.start()

    missing_module = None
    started = time.time()
    for line in iter(proc.stdout.readline, ""):
        line = line.rstrip("\n")
        log(f"[depth] {line}")
        if cancel_event is not None and cancel_event.is_set():
            break
        mm = re.search(r"ModuleNotFoundError: No module named ['\"]?([\w.]+)['\"]?", line)
        if mm:
            missing_module = mm.group(1)
        m = _PROGRESS_RE.search(line)
        if m:
            i, t = int(m.group(1)), int(m.group(2))
            pct = 10.0 + 70.0 * (i / max(t, 1)) if t else 10.0
            on_progress("depth", pct, f"depth {i}/{t} frames")

    if cancel_event is not None and cancel_event.is_set():
        try:
            proc.kill()
        except Exception:
            pass
        proc.wait()
        mt.join(timeout=5)
        raise JobCancelled("cancelled during depth estimation")

    proc.stdout.close()
    proc.wait()
    mt.join(timeout=5)

    if proc.returncode != 0:
        hint = ""
        if missing_module:
            hint = (
                f" -> missing Python dependency '{missing_module}'. "
                "Install the Depth-Anything-3 env first."
            )
        raise JobFailed(
            f"depth exited with code {proc.returncode} "
            f"after {time.time() - started:.1f}s (see job log){hint}"
        )

    # 校验产物：原始灰度文件 + info 必须存在且有帧
    if not out_raw.is_file() or not out_info.is_file():
        raise JobFailed("depth estimation finished but produced no grayscale frames")
    import json as _json
    with open(out_info, encoding="utf-8") as f:
        info = _json.load(f)
    n = int(info.get("n") or 0)
    if n <= 0:
        raise JobFailed("depth estimation produced 0 grayscale frames")
    log(f"gray frames: {n} ({info.get('width')}x{info.get('height')})")
    return {"total_images": n, "width": int(info.get("width") or 0), "height": int(info.get("height") or 0),
            "da3_seconds": round(time.time() - started, 2)}


# ---------------------------------------------------------------------------
# video building
# ---------------------------------------------------------------------------
def _build_output_video(cfg, ws, rep, log, cancel_event):
    """旧契约：输出 = 全彩原始视频重编码（H.264/yuv420p + AAC，帧率与输入一致）。"""
    out_name = "output.mp4"
    rep("reencode", 87, "re-encoding the original video (same fps as input)...")
    t0 = time.time()
    _CancelGuard.call(
        reencode_video,
        ws.input_video,
        ws.output_dir / out_name,
        crf=cfg["video"]["video_crf"],
        preset=cfg["video"]["video_preset"],
        log=log,
        cancel_event=cancel_event,
    )
    rep("reencode", 98, "output video built")
    return {
        "made": {"output": out_name},
        "build_seconds": round(time.time() - t0, 2),
    }


def _build_depth_video(cfg, ws, fps, rep, log, cancel_event):
    """输出 = 灰度深度视频：把 depth.raw（逐帧 uint8 灰度）+ depth_info.json 编码为 output.mp4。

    ffmpeg rawvideo(gray) → libx264/yuv420p，帧率=抽帧帧率 → 时长与输入一致。
    """
    import json as _json

    out_name = "output.mp4"
    out_raw = ws.da3_out / "depth.raw"
    out_info = ws.da3_out / "depth_info.json"
    if not out_raw.is_file() or not out_info.is_file():
        raise JobFailed("no grayscale depth frames available to build the video")

    with open(out_info, encoding="utf-8") as f:
        info = _json.load(f)
    W, H, n = int(info["width"]), int(info["height"]), int(info["n"])
    if n <= 0 or W <= 0 or H <= 0:
        raise JobFailed(f"bad grayscale depth info: {info}")

    rep("render", 88, "encoding grayscale depth video...")
    t0 = time.time()
    ws.output_dir.mkdir(parents=True, exist_ok=True)
    run_cmd(
        [
            "ffmpeg", "-y",
            "-f", "rawvideo",
            "-pix_fmt", "gray",
            "-s", f"{W}x{H}",
            "-r", f"{float(fps):.6f}",
            "-i", str(out_raw),
            "-c:v", "libx264",
            "-crf", str(cfg["video"]["video_crf"]),
            "-preset", str(cfg["video"]["video_preset"]),
            "-pix_fmt", "yuv420p",
            "-movflags", "+faststart",
            str(ws.output_dir / out_name),
        ],
        log=log,
        cancel_event=cancel_event,
    )
    rep("render", 98, "grayscale depth video built")
    return {
        "made": {"output": out_name},
        "build_seconds": round(time.time() - t0, 2),
    }


# ---------------------------------------------------------------------------
# artifacts + meta
# ---------------------------------------------------------------------------
def _collect_artifacts(cfg, ws, made):
    artifacts = []

    def add(key, name, rel_path, kind="file"):
        p = ws.root / rel_path
        if p.is_file():
            artifacts.append({
                "key": key, "name": name, "path": str(rel_path),
                "kind": kind, "size": p.stat().st_size,
            })

    # 主输出视频（灰度深度视频 或 原视频重编码）
    for key_i, fname in made.items():
        add(f"video:{key_i}", fname, f"output/{fname}", "video")

    # 调试产物：逐帧灰度原始数据（可选下载）
    if cfg["cleanup"]["keep_da3_results"]:
        add("depth_raw", "depth.gray", "da3/depth.raw")
        add("depth_info", "depth_info.json", "da3/depth_info.json")

    return artifacts


def _write_meta(ws, summary):
    import json
    with open(ws.root / "meta.json", "w", encoding="utf-8") as f:
        json.dump(summary, f, ensure_ascii=False, indent=2)


def _now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _check_cancel(ev):
    if ev is not None and ev.is_set():
        raise JobCancelled("job cancelled")


# ---------------------------------------------------------------------------
# main pipeline
# ---------------------------------------------------------------------------
def run_job(
    cfg: dict,
    job_id: str,
    input_stream: Optional[bytes] = None,
    input_file: Optional[str] = None,
    input_name: str = "video.mp4",
    on_progress: Callable[[str, float, str], None] = lambda *a: None,
    log: Callable[[str], None] = lambda *a: None,
    cancel_event: Optional[threading.Event] = None,
) -> dict:
    """Execute the full video -> grayscale-depth-video pipeline and return the result dict."""
    check_ffmpeg()
    ws = JobWorkspace(cfg["paths"]["jobs_root"], job_id, input_name)
    t_start = time.time()

    def rep(stage, pct, msg):
        on_progress(stage, pct, msg)

    # ---- 1. save uploaded video -------------------------------------------
    if input_stream is not None:
        ws.input_video.write_bytes(input_stream)
        log(f"input video saved -> {ws.input_video}")
    elif input_file is not None:
        src = Path(input_file)
        if not src.exists():
            raise JobFailed(f"uploaded file missing: {src}")
        if src.resolve() != ws.input_video.resolve():
            shutil.copy2(src, ws.input_video)
            log(f"input video copied -> {ws.input_video}")
        else:
            log(f"input video already staged -> {ws.input_video}")
    else:
        raise JobFailed("no input video given")
    rep("input", 1, "video saved")
    _check_cancel(cancel_event)

    # ---- 2. probe input ----------------------------------------------------
    try:
        probe_info = probe(ws.input_video)
    except Exception as e:
        raise JobFailed(f"could not read the input video: {e}")
    log(f"probe: {probe_info}")
    rep("input", 2, "video parsed")

    # ---- 3. extract frames --------------------------------------------------
    fps_cfg = cfg["video"]["input_fps"]
    try:
        fps_ok = fps_cfg not in (None, "auto") and 0.0 < float(fps_cfg) <= 120.0
    except (TypeError, ValueError):
        fps_ok = False
    if fps_ok:
        fps = float(fps_cfg)
    else:
        src_fps = probe_info.get("fps")
        max_fps = float(cfg["video"]["max_fps"])
        fps = min(src_fps, max_fps) if src_fps else max_fps
        fps = max(fps, 1.0)
    scale_cfg = cfg["video"]["extract_scale"]
    if not (isinstance(scale_cfg, int) and scale_cfg > 0):
        scale_cfg = 640
    log(f"extracting frames @ {fps:.4f} fps, scale={scale_cfg}")
    rep("extract", 3, "extracting frames with ffmpeg...")
    frames = _CancelGuard.call(
        extract_frames,
        ws.input_video,
        ws.images_dir,
        fps=fps,
        scale=scale_cfg,
        quality=cfg["video"]["extract_quality"],
        log=log,
        cancel_event=cancel_event,
    )
    if not frames:
        raise JobFailed("ffmpeg extracted 0 frames from the input video")
    n_extracted = len(frames)
    rep("extract", 8, f"extracted {n_extracted} frames")
    _check_cancel(cancel_event)

    # ---- 4. run self-implemented depth estimation ----------------------------
    depth_info = _run_depth_video(cfg, ws, on_progress=rep, log=log, cancel_event=cancel_event)
    rep("render", 85, "depth done, building grayscale depth video...")
    _check_cancel(cancel_event)

    # ---- 5. build output video ------------------------------------------------
    if cfg["video"]["output_mode"] == "original":
        result = _CancelGuard.call(_build_output_video, cfg, ws, rep, log, cancel_event)
    else:
        result = _CancelGuard.call(_build_depth_video, cfg, ws, fps, rep, log, cancel_event)

    # ---- 6. artifacts + meta + cleanup ----------------------------------------
    total_seconds = time.time() - t_start
    summary = {
        "job_id": job_id,
        "status": "done",
        "created_at": _now_iso(),
        "input": {"name": Path(ws.input_video).name, "probe": probe_info},
        "params": {
            "extract_fps": fps,
            "extract_scale": cfg["video"]["extract_scale"],
            "input_fps": probe_info.get("fps"),
            "output_fps": probe_info.get("fps")
            if cfg["video"]["output_mode"] == "original"
            else fps,
            "output": "grayscale depth video (self-implemented, no DA3-Streaming)"
            if cfg["video"]["output_mode"] != "original"
            else "original video (re-encoded)",
        },
        "frames": {
            "extracted": n_extracted,
            "depth_frames": depth_info["total_images"],
        },
        "timing": {
            "depth_seconds": round(depth_info["da3_seconds"], 2),
            "video_build_seconds": result["build_seconds"],
            "total_seconds": round(total_seconds, 2),
        },
        "artifacts": _collect_artifacts(cfg, ws, result["made"]),
        "messages": [],
    }
    _write_meta(ws, summary)
    ws.cleanup_temp(cfg)
    log(f"job finished in {total_seconds:.1f}s")
    return summary
