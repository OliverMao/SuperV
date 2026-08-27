"""ffmpeg / ffprobe helpers used across the DA3 video service."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import threading
import zipfile
from pathlib import Path
from typing import Callable, List, Optional, Sequence, Union

FFMPEG = "ffmpeg"
FFPROBE = "ffprobe"

LogFn = Optional[Callable[[str], None]]


class CancelledError(RuntimeError):
    """Raised when a command is aborted via its cancel_event."""



def check_ffmpeg() -> None:
    """Raise a clear error if ffmpeg / ffprobe are not on PATH."""
    missing = [b for b in (FFMPEG, FFPROBE) if shutil.which(b) is None]
    if missing:
        raise RuntimeError(
            f"{', '.join(missing)} not found on PATH. "
            "Please install ffmpeg and add it to PATH."
        )


def _parse_fps(spec: Optional[str]) -> Optional[float]:
    if not spec:
        return None
    try:
        num, den = str(spec).split("/")
        num, den = float(num), float(den)
        if den and 0.0 < num / den < 600.0:
            return num / den
    except Exception:
        pass
    return None


def probe(video_path: Union[str, Path]) -> dict:
    """Return basic metadata of a video file."""
    video_path = str(video_path)
    cmd = [
        FFPROBE, "-v", "error",
        "-show_entries",
        "format=duration:stream=index,codec_type,width,height,r_frame_rate,avg_frame_rate,nb_frames,channels",
        "-of", "json",
        video_path,
    ]
    out = subprocess.run(cmd, capture_output=True, text=True, check=True).stdout
    data = json.loads(out)

    info: dict = {
        "duration": None, "fps": None, "width": None, "height": None,
        "nb_frames": None, "has_audio": False,
    }
    fmt = data.get("format") or {}
    if fmt.get("duration"):
        try:
            info["duration"] = float(fmt["duration"])
        except (TypeError, ValueError):
            pass
    for s in data.get("streams", []):
        if s.get("codec_type") == "video":
            try:
                info["width"] = int(s["width"])
                info["height"] = int(s["height"])
            except (TypeError, ValueError):
                pass
            fps = _parse_fps(s.get("avg_frame_rate")) or _parse_fps(s.get("r_frame_rate"))
            if fps:
                info["fps"] = fps
            if s.get("nb_frames"):
                try:
                    info["nb_frames"] = int(s["nb_frames"])
                except (TypeError, ValueError):
                    pass
        elif s.get("codec_type") == "audio":
            info["has_audio"] = True
    return info


def run_cmd(
    cmd: Sequence[str],
    log: LogFn = None,
    cancel_event: Optional[threading.Event] = None,
    check: bool = True,
) -> subprocess.CompletedProcess:
    """Run a command, streaming stdout+stderr line by line to ``log``.

    Supports cancellation: if ``cancel_event`` gets set while the command is
    running, the process is killed and ``JobCancelled`` is raised by the caller
    (this function raises ``CancelledError`` via ``RuntimeError``).
    """
    if log:
        log("$ " + " ".join(str(c) for c in cmd))
    proc = subprocess.Popen(
        [str(c) for c in cmd],
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
    )

    def _reader():
        for line in iter(proc.stdout.readline, ""):
            if log:
                log(line.rstrip("\n"))
            if cancel_event is not None and cancel_event.is_set():
                break
        proc.stdout.close()
        try:
            proc.wait()
        except Exception:
            pass

    # If the process finishes we still need to drain remaining lines; only the
    # main thread calls proc.wait(). A reader thread that raises cannot signal
    # the caller, so we poll the cancel flag from the main thread as well.
    t = threading.Thread(target=_reader, daemon=True)
    t.start()
    while True:
        try:
            proc.wait(timeout=0.25)
            break
        except subprocess.TimeoutExpired:
            if cancel_event is not None and cancel_event.is_set():
                try:
                    proc.kill()
                except Exception:
                    pass
                proc.wait()
                t.join(timeout=5)
                raise CancelledError("command cancelled")
    t.join(timeout=5)

    if check and proc.returncode != 0:
        raise RuntimeError(f"command failed (exit={proc.returncode}): {cmd[0]}")
    return proc


def extract_frames(
    video_path: Union[str, Path],
    out_dir: Union[str, Path],
    fps: Optional[float] = None,
    scale: Optional[int] = None,
    quality: int = 2,
    log: LogFn = None,
    cancel_event: Optional[threading.Event] = None,
) -> List[str]:
    """Extract frames of a video into ``out_dir/frame_%06d.png`` (1-indexed)."""
    check_ffmpeg()
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    for f in out_dir.iterdir():
        if f.is_file():
            f.unlink()

    vf = f"fps={fps:.6f}" if fps else "fps=30"
    if scale:
        vf += f",scale={int(scale)}:-2"

    pattern = str(out_dir / "frame_%06d.png")
    cmd = [
        FFMPEG, "-y",
        "-i", str(video_path),
        "-vf", vf,
        "-q:v", str(quality),
        pattern,
    ]
    run_cmd(cmd, log=log, cancel_event=cancel_event)

    frames = sorted(p for p in out_dir.glob("frame_*.png"))
    return [str(p) for p in frames]


def reencode_video(
    in_path: Union[str, Path],
    out_path: Union[str, Path],
    crf: int = 18,
    preset: str = "medium",
    log: LogFn = None,
    cancel_event: Optional[threading.Event] = None,
) -> None:
    """Re-encode the *original* video into a browser-friendly mp4.

    输出 = 原始视频本身（内容不变）：H.264 + yuv420p + AAC，保留音轨。
    刻意不传 -r / 不做 fps 滤镜 —— 输出帧率与输入完全一致（CFR/VFR 原样保留）。
    """
    check_ffmpeg()
    out_path = Path(out_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    cmd = [
        FFMPEG, "-y",
        "-i", str(in_path),
        "-map", "0:v:0",
        "-map", "0:a:0?",        # 有音轨则保留，无音轨则自动省略
        "-c:v", "libx264",
        "-crf", str(crf),
        "-preset", preset,
        "-pix_fmt", "yuv420p",
        "-c:a", "aac",
        "-movflags", "+faststart",
        str(out_path),
    ]
    run_cmd(cmd, log=log, cancel_event=cancel_event)


def make_zip(src_dir: Union[str, Path], zip_path: Union[str, Path], log: LogFn = None) -> str:
    """Zip a directory into a single archive file."""
    src_dir = Path(src_dir)
    zip_path = Path(zip_path)
    zip_path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_STORED) as zf:
        for f in sorted(src_dir.rglob("*")):
            if f.is_file():
                zf.write(f, f.relative_to(src_dir))
    if log:
        log(f"zipped {src_dir} -> {zip_path}")
    return str(zip_path)
