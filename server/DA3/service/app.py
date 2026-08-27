"""HTTP service wrapping DA3-Streaming（简单契约）.

Input  : a video file（原始视频，multipart 上传，字段名 file）
Output : 灰度深度视频（逐帧深度归一化为灰度，H.264/yuv420p，帧率=抽帧帧率，时长与输入一致）
         + 逐帧深度结果（depth/conf npz，可选下载，调试用）
快速深度模式：只跑逐 chunk 前向 + 逐帧深度落盘，砍掉对齐/回环/点云/位姿 → 快

Run:
    cd service
    pip install -r requirements.txt
    uvicorn app:app --host 0.0.0.0 --port 8600
or  python app.py
"""

from __future__ import annotations

import copy
import os
import shutil
import subprocess
import threading
import time
import traceback
import uuid
from collections import deque
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

import yaml
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse

import pipeline_runner
from video_utils import check_ffmpeg

SERVICE_DIR = Path(__file__).resolve().parent
DEFAULT_CONFIG = SERVICE_DIR / "service_config.yaml"

# ===========================================================================
# configuration
# ===========================================================================
def _load_raw_config() -> dict:
    path = Path(os.environ.get("DA3_SVC_CONFIG", str(DEFAULT_CONFIG)))
    if not path.exists():
        raise RuntimeError(f"service config not found: {path}")
    with open(path, "r", encoding="utf-8") as f:
        raw = yaml.full_load(f) or {}
    if os.environ.get("DA3_SVC_PORT"):
        raw = copy.deepcopy(raw)
        raw.setdefault("server", {})["port"] = int(os.environ["DA3_SVC_PORT"])
    return raw


RAW_CFG = _load_raw_config()

_SERVER = RAW_CFG.get("server", {}) or {}
MAX_UPLOAD = int(_SERVER.get("max_upload_mb", 1024)) * 1024 * 1024
ALLOWED_EXT = [e.lower() for e in _SERVER.get("allowed_extensions", [])]
CONCURRENCY = max(1, int(_SERVER.get("worker_concurrency", 1)))
KEEP_JOB_HOURS = float(_SERVER.get("keep_job_hours", 24))

# ===========================================================================
# job model
# ===========================================================================
@dataclass
class Job:
    job_id: str
    input_name: str
    params: dict
    cfg: dict
    created_at: float = 0.0
    state: str = "queued"           # queued | running | done | failed | cancelled
    stage: str = "waiting"
    message: str = "in queue"
    progress: float = 0.0
    started_at: Optional[float] = None
    finished_at: Optional[float] = None
    log: deque = field(default_factory=lambda: deque(maxlen=2000))
    result: Optional[dict] = None
    error: Optional[str] = None
    cancel_event: threading.Event = field(default_factory=threading.Event)
    to_delete: bool = False
    workspace: Optional[Path] = None

    def to_dict(self, with_log: bool = False) -> dict:
        d = {
            "job_id": self.job_id,
            "state": self.state,
            "stage": self.stage,
            "message": self.message,
            "progress": round(self.progress, 1),
            "input_name": self.input_name,
            "params": self.params,
            "created_at": ts(self.created_at),
            "started_at": ts(self.started_at),
            "finished_at": ts(self.finished_at),
            "error": self.error,
        }
        if with_log:
            d["log"] = list(self.log)
        if self.result:
            d["result"] = self.result
        return d


def ts(t):
    if not t:
        return None
    return datetime.fromtimestamp(t, tz=timezone.utc).isoformat(timespec="seconds")


# ===========================================================================
# global job registry + worker threads
# ===========================================================================
LOCK = threading.RLock()
JOBS: dict = {}
SHUTDOWN = threading.Event()
WORKERS: list = []
JANITOR = None

_BASE_CFG = pipeline_runner.build_cfg(RAW_CFG)  # raise early if config broken

# 可分配的物理卡池（支持单卡/多卡轮流分配）
GPU_POOL: list = list(_BASE_CFG["da3"]["gpu_ids"])
_gpu_rr = [0]  # round-robin 计数器（在 LOCK 下使用）


# ===========================================================================
# 启动预加载（preload：把模型加载进显存 + 环境校验）
# ===========================================================================
# 说明：DA3 主脚本以「每任务一个子进程」方式运行，模型本身无法跨任务常驻显存；
# 启动预加载的作用是：
#   1. 启动即校验 权重/CUDA/显存 —— 缺权重、CUDA 报错、显存不足时立即暴露（fail-fast）；
#   2. 预热 OS page cache 与 CUDA 上下文 —— 后续每个任务的模型加载明显更快；
#   3. /health 可查询 preload.state（running/ok/failed），部署后一眼确认服务就绪。
PRELOAD = {
    "state": "pending",      # pending | running | ok | failed | disabled
    "message": "not started",
    "gpu_id": None,
    "started_at": None,      # epoch
    "elapsed_s": 0.0,
    "finished_at": None,     # iso
}
PRELOAD_WAIT_MAX_S = 600.0   # worker 最多等待预加载 10 分钟（防止预热异常卡死任务队列）


def _preload_log(line: str):
    print(f"[preload] {line}", flush=True)


def _preload_thread(cfg: dict):
    """服务启动时跑一次小的真实 DA3 任务（3 帧合成画面）：
    模型加载进 GPU 显存并完整前向一次。失败只记录日志，不阻止服务启动。"""
    p = copy.deepcopy(cfg)
    gpu = int(GPU_POOL[0])
    p["da3"]["gpu_id"] = gpu
    pre_root = Path(cfg["paths"]["jobs_root"]).parent / "preload"
    ws = None
    with LOCK:
        PRELOAD.update(state="running", gpu_id=gpu,
                       message=f"warming up on gpu {gpu} ...",
                       started_at=time.time())
    t0 = time.time()
    try:
        check_ffmpeg()
        ws = pipeline_runner.JobWorkspace(str(pre_root), "warmup", "warmup.mp4")
        # ffmpeg 生成 3 帧合成画面（640x360，3fps x 1s），足以触发一个完整 chunk 前向
        subprocess.run(
            ["ffmpeg", "-y", "-loglevel", "error",
             "-f", "lavfi", "-i", "testsrc=size=640x360:rate=3:duration=1",
             "-q:v", "2", str(ws.images_dir / "%03d.jpg")],
            check=True,
        )
        n_frames = len(list(ws.images_dir.glob("*.jpg")))
        _preload_log(f"synthetic frames generated: {n_frames} -> {ws.images_dir}")
        # 自研深度视频驱动（不再使用官方 DA3-Streaming）
        pipeline_runner._run_depth_video(
            p, ws,
            on_progress=lambda stage, pct, msg: _preload_log(f"[{stage}] {pct:.0f}% {msg}"),
            log=_preload_log,
            cancel_event=None,
        )
        with LOCK:
            PRELOAD.update(state="ok", gpu_id=gpu,
                           message=f"model pre-loaded & validated on gpu {gpu}",
                           elapsed_s=round(time.time() - t0, 1),
                           finished_at=ts(time.time()))
        _preload_log(f"OK in {PRELOAD['elapsed_s']}s (gpu {gpu}) — page cache / CUDA 已预热，后续任务加载模型更快")
    except Exception as e:  # noqa: BLE001
        with LOCK:
            PRELOAD.update(state="failed", gpu_id=gpu,
                           message=str(e)[:800],
                           elapsed_s=round(time.time() - t0, 1),
                           finished_at=ts(time.time()))
        _preload_log(f"FAILED: {e}")
        _preload_log(traceback.format_exc(limit=5))
    finally:
        if ws is not None:
            ws.remove_all()


def _worker_thread(idx: int, cfg: dict):
    while not SHUTDOWN.is_set():
        # 等待启动预加载结束（避免预热与任务同卡抢显存）；超时则放行，任务自行 fail-fast
        with LOCK:
            preload_running = (
                PRELOAD["state"] == "running"
                and time.time() - float(PRELOAD.get("started_at") or 0) < PRELOAD_WAIT_MAX_S
            )
        if preload_running:
            SHUTDOWN.wait(0.5)
            continue
        with LOCK:
            running = sum(1 for j in JOBS.values() if j.state == "running")
            job = None
            if running < CONCURRENCY:
                for j in sorted(JOBS.values(), key=lambda x: x.created_at):
                    if j.state == "queued":
                        job = j
                        break
            if job is not None:
                # 物理卡分配：在 GPU_POOL 里轮流分配（接口不暴露 GPU 参数）
                assigned = GPU_POOL[_gpu_rr[0] % len(GPU_POOL)]
                _gpu_rr[0] += 1
                job.cfg["da3"]["gpu_id"] = int(assigned)
                job.state = "running"
                job.started_at = time.time()
                job.stage = "starting"
                job.message = f"worker acquired (gpu {assigned})"

        if job is None:
            SHUTDOWN.wait(0.5)
            continue

        def _progress(stage, pct, msg):
            with LOCK:
                job.stage = stage
                job.progress = min(100.0, max(job.progress, pct))
                job.message = msg

        def _log(line):
            with LOCK:
                job.log.append(line)

        try:
            result = pipeline_runner.run_job(
                job.cfg,
                job.job_id,
                input_file=os.path.join(
                    str(job.workspace), "input", job.input_name
                ) if job.workspace else None,
                input_name=job.input_name,
                on_progress=_progress,
                log=_log,
                cancel_event=job.cancel_event,
            )
            with LOCK:
                job.state = "done"
                job.progress = 100.0
                job.stage = "done"
                job.message = "finished"
                job.result = result
                job.error = None
        except pipeline_runner.JobCancelled:
            with LOCK:
                job.state = "cancelled"
                job.stage = "cancelled"
                job.message = "job was cancelled"
                job.log.append("[service] job cancelled")
        except Exception as e:  # noqa: BLE001
            with LOCK:
                job.state = "failed"
                job.stage = "failed"
                job.message = "failed"
                job.error = str(e)
                job.log.append(f"[service] ERROR: {e}")
                job.log.append(traceback.format_exc())
        finally:
            with LOCK:
                job.finished_at = time.time()


def _janitor_thread(keep_hours: float):
    while not SHUTDOWN.is_set():
        SHUTDOWN.wait(60)
        now = time.time()
        with LOCK:
            for j in list(JOBS.values()):
                if j.state in ("done", "failed", "cancelled"):
                    expired = j.finished_at and (now - j.finished_at) > keep_hours * 3600
                    if j.to_delete or expired:
                        if j.workspace and j.workspace.exists():
                            shutil.rmtree(j.workspace, ignore_errors=True)
                        JOBS.pop(j.job_id, None)


def _start_workers():
    global JANITOR
    with LOCK:
        if WORKERS:
            return
    for i in range(CONCURRENCY):
        t = threading.Thread(target=_worker_thread, args=(i, _BASE_CFG), daemon=True)
        t.start()
        WORKERS.append(t)
    JANITOR = threading.Thread(target=_janitor_thread, args=(KEEP_JOB_HOURS,), daemon=True)
    JANITOR.start()


@asynccontextmanager
async def lifespan(_: FastAPI):
    if _BASE_CFG["da3"].get("preload_on_start", True):
        threading.Thread(target=_preload_thread, args=(_BASE_CFG,), daemon=True).start()
        print("[service] model preload started — 跟踪日志前缀 [preload]，状态见 /health -> preload", flush=True)
    else:
        with LOCK:
            PRELOAD.update(state="disabled", message="preload_on_start=false")
        print("[service] model preload disabled (da3.preload_on_start=false)", flush=True)
    _start_workers()
    yield
    SHUTDOWN.set()


app = FastAPI(
    title="DA3-Streaming Video Service",
    version="2.0.0",
    description="Video-in / video-out HTTP service wrapping ByteDance DA3-Streaming. "
                "契约：输入原始视频 → 输出灰度深度视频（快速深度模式，帧率=抽帧帧率）。",
    lifespan=lifespan,
)


# ===========================================================================
# helpers
# ===========================================================================
def _get_job(job_id: str) -> Job:
    with LOCK:
        job = JOBS.get(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail=f"job not found: {job_id}")
    return job


def _resolve_artifact(job: Job, artifact: str) -> tuple[str, str]:
    """Return (relative_path, display_name) for an artifact key."""
    artifacts = (job.result or {}).get("artifacts", []) if job.result else []
    if not job.result:
        raise HTTPException(status_code=404, detail="job has no result yet")

    if artifact in ("", "output", "main"):
        # 主输出视频（灰度深度视频）
        for a in artifacts:
            if a["key"] == "video:output":
                return a["path"], a["name"]
        for a in artifacts:
            if a["key"].startswith("video:"):
                return a["path"], a["name"]
        raise HTTPException(status_code=404, detail="no output video produced")

    # 附加产物（depth / loop_closures / sim3_opt ...，调试用）
    for a in artifacts:
        if a["key"] == artifact or a["key"] == f"video:{artifact}":
            return a["path"], a["name"]
    raise HTTPException(status_code=404, detail=f"unknown artifact: {artifact}")


def _safe_path(ws_root: Path, rel: str) -> Path:
    p = (ws_root / rel).resolve()
    if not p.is_file() or not str(p).startswith(str(ws_root.resolve())):
        raise HTTPException(status_code=404, detail="artifact not available")
    return p


def _sanitize_name(name: str) -> str:
    name = Path(name or "video.mp4").name
    name = "".join(c for c in name if c.isalnum() or c in "._- ")
    return name or "video.mp4"


# ===========================================================================
# endpoints
# ===========================================================================
@app.get("/health")
def health():
    with LOCK:
        queued = sum(1 for j in JOBS.values() if j.state == "queued")
        running = sum(1 for j in JOBS.values() if j.state == "running")
        done = sum(1 for j in JOBS.values() if j.state == "done")
        failed = sum(1 for j in JOBS.values() if j.state == "failed")
        preload = dict(PRELOAD)
    ffmpeg = shutil.which("ffmpeg") is not None
    return {
        "status": "ok" if ffmpeg else "degraded",
        "ffmpeg": ffmpeg,
        "gpu_ids": GPU_POOL,
        "repo_root": _BASE_CFG["da3"]["repo_root"],
        "preload": preload,
        "jobs": {"queued": queued, "running": running, "done": done, "failed": failed},
        "concurrency": CONCURRENCY,
    }


@app.post("/api/video/process")
async def process_video(file: UploadFile = File(...)):
    """上传原始视频，创建任务。

    简单契约：只收一个字段 `file`（原始视频）；帧率/分辨率/GPU 等全部由
    服务内部配置决定，不需要（也不接受）任何请求参数。
    """
    ext = Path(file.filename or "").suffix.lower()
    if ALLOWED_EXT and ext not in ALLOWED_EXT:
        raise HTTPException(
            status_code=400,
            detail=f"unsupported extension '{ext}', allowed: {ALLOWED_EXT}",
        )

    job_id = "job_" + uuid.uuid4().hex[:12]
    in_name = _sanitize_name(file.filename or "video.mp4")
    jobs_root = Path(_BASE_CFG["paths"]["jobs_root"])
    ws_root = jobs_root / job_id
    in_dir = ws_root / "input"
    in_dir.mkdir(parents=True, exist_ok=True)
    dest = in_dir / in_name

    size = 0
    try:
        with dest.open("wb") as f:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                size += len(chunk)
                if size > MAX_UPLOAD:
                    raise HTTPException(
                        status_code=413,
                        detail=f"upload exceeds max_upload_mb={MAX_UPLOAD // (1024 * 1024)}",
                    )
                f.write(chunk)
    except Exception:
        shutil.rmtree(ws_root, ignore_errors=True)
        raise
    if size == 0:
        shutil.rmtree(ws_root, ignore_errors=True)
        raise HTTPException(status_code=400, detail="uploaded file is empty")

    try:
        job_cfg = pipeline_runner.build_cfg(copy.deepcopy(RAW_CFG))
    except Exception as e:
        shutil.rmtree(ws_root, ignore_errors=True)
        raise HTTPException(status_code=500, detail=f"config error: {e}")

    job = Job(
        job_id=job_id,
        input_name=in_name,
        params={},
        cfg=job_cfg,
        created_at=time.time(),
        workspace=ws_root,
    )
    job.log.append(
        f"[service] received {in_name} ({size / 1024 / 1024:.1f} MiB), "
        f"output = grayscale depth video (fast mode)"
    )

    with LOCK:
        JOBS[job_id] = job
    _start_workers()

    return {
        "job_id": job_id,
        "state": job.state,
        "status_url": f"/api/jobs/{job_id}",
        "download_url": f"/api/jobs/{job_id}/download",
    }


@app.get("/api/jobs")
def list_jobs(limit: int = 100):
    with LOCK:
        jobs = sorted(JOBS.values(), key=lambda x: x.created_at, reverse=True)[:limit]
        return {"jobs": [j.to_dict(False) for j in jobs]}


@app.get("/api/jobs/{job_id}")
def job_status(job_id: str, with_log: bool = False):
    return _get_job(job_id).to_dict(with_log=with_log)


@app.get("/api/jobs/{job_id}/log")
def job_log(job_id: str):
    job = _get_job(job_id)
    return {"job_id": job_id, "log": list(job.log)}


@app.get("/api/jobs/{job_id}/artifacts")
def job_artifacts(job_id: str):
    job = _get_job(job_id)
    if not job.result:
        raise HTTPException(status_code=404, detail="job has no result yet")
    list_ = []
    for a in job.result.get("artifacts", []):
        a = dict(a)
        a["url"] = f"/api/jobs/{job_id}/download?artifact={a['key']}"
        list_.append(a)
    return {"job_id": job_id, "artifacts": list_}


@app.get("/api/jobs/{job_id}/download")
def download(job_id: str, artifact: str = "output"):
    job = _get_job(job_id)
    if job.state not in ("done",):  # allow result only when finished
        raise HTTPException(status_code=409, detail=f"job not finished (state={job.state})")
    rel, name = _resolve_artifact(job, artifact)
    path = _safe_path(job.workspace, rel)
    media_type = None
    if name.lower().endswith(".ply"):
        media_type = "application/octet-stream"
    return FileResponse(str(path), filename=name, media_type=media_type)


@app.delete("/api/jobs/{job_id}")
def delete_job(job_id: str):
    job = _get_job(job_id)
    with LOCK:
        job.to_delete = True
        job.cancel_event.set()
        if job.state != "running":
            if job.workspace and job.workspace.exists():
                shutil.rmtree(job.workspace, ignore_errors=True)
            JOBS.pop(job_id, None)
    return {"job_id": job_id, "deleted": True}


# ===========================================================================
# /help —— 输入/输出格式与请求方式说明
# ===========================================================================
def _help_payload() -> dict:
    return {
        "service": "DA3-Streaming HTTP Service",
        "version": app.version,
        "summary": "简单契约：输入原始视频 → 输出灰度深度视频（自研实现：直接调 Depth-Anything-3 模型，"
                   "不再使用官方 DA3-Streaming；逐帧深度归一化为灰度，H.264/yuv420p，帧率=抽帧帧率，"
                   "时长与输入一致）",
        "input": {
            "type": "multipart/form-data",
            "field": "file",
            "formats": ALLOWED_EXT or [".mp4", ".mov", ".avi", ".mkv", ".webm", ".m4v", ".flv"],
            "max_size": f"{MAX_UPLOAD // (1024 * 1024)} MB",
            "其他参数": "无。帧率/抽帧/GPU 等全部由服务内部配置决定，无需传参",
        },
        "output": {
            "type": "video/mp4 (H.264 + yuv420p, 灰度深度视频, 帧率=抽帧帧率)",
            "主输出": "output.mp4 —— 灰度深度视频（逐帧深度归一化为灰度；越近越暗、越远越亮）",
            "附加产物（可选，调试/二次开发用）": {
                "depth": "逐帧深度结果 zip（frame_N.npz：depth/conf/intrinsics，抽帧帧率 ≤ video.max_fps）",
            },
        },
        "flow": [
            "POST /api/video/process 上传原始视频 -> 创建任务，返回 job_id",
            "GET /api/jobs/{job_id} 轮询状态（state/progress/message）",
            "GET /api/jobs/{job_id}/download 获取输出视频（灰度深度视频，帧率=抽帧帧率）",
            "也可用 client_example.py 一键完成：python client_example.py demo.mp4",
        ],
        "endpoints": {
            "POST /api/video/process": "上传原始视频创建任务（multipart，仅 file 字段）",
            "GET /api/jobs": "任务列表",
            "GET /api/jobs/{job_id}": "任务状态/进度/结果",
            "GET /api/jobs/{job_id}/log": "任务日志",
            "GET /api/jobs/{job_id}/artifacts": "产物列表",
            "GET /api/jobs/{job_id}/download": "下载输出视频（默认 output；?artifact=... 取附加产物）",
            "DELETE /api/jobs/{job_id}": "取消并删除任务",
            "GET /health": "健康检查（含 preload 预加载状态：state=running/ok/failed）",
            "GET /help": "本说明",
        },
        "examples": {
            "curl_upload": "curl -X POST http://{HOST}:{PORT}/api/video/process -F \"file=@./demo.mp4\"",
            "curl_status": "curl http://{HOST}:{PORT}/api/jobs/<job_id>",
            "curl_download": "curl -OJ 'http://{HOST}:{PORT}/api/jobs/<job_id>/download'",
            "curl_download_depth": "curl -OJ 'http://{HOST}:{PORT}/api/jobs/<job_id>/download?artifact=depth'",
            "python_client": "python client_example.py demo.mp4",
        },
        "server": {
            "host": _SERVER.get("host", "0.0.0.0"),
            "port": int(_SERVER.get("port", 8600)),
            "concurrency": CONCURRENCY,
            "gpu_pool": GPU_POOL,
            "keep_job_hours": KEEP_JOB_HOURS,
        },
    }


def _payload_to_text(p: dict) -> str:
    lines = []
    lines.append("=" * 64)
    lines.append(f"{p['service']}  v{p['version']}")
    lines.append(f"{p['summary']}")
    lines.append("=" * 64)
    lines.append("")

    lines.append("【输入格式】")
    lines.append(f"  - 方式: {p['input']['type']}，字段名: {p['input']['field']}")
    lines.append(f"  - 类型: {', '.join(p['input']['formats'])}")
    lines.append(f"  - 大小限制: {p['input']['max_size']}")
    lines.append(f"  - 其他参数: {p['input']['其他参数']}")
    lines.append("")

    lines.append("【输出格式】")
    lines.append(f"  - 类型: {p['output']['type']}")
    lines.append(f"  - 主输出: {p['output']['主输出']}")
    lines.append("  - 附加产物(可选，?artifact=... 下载):")
    for k, v in p["output"]["附加产物（可选，调试/二次开发用）"].items():
        lines.append(f"      {k}: {v}")
    lines.append("")

    lines.append("【请求流程】")
    for i, s in enumerate(p["flow"], 1):
        lines.append(f"  {i}. {s}")
    lines.append("")

    lines.append("【接口列表】")
    for k, v in p["endpoints"].items():
        lines.append(f"  {k:45s} {v}")
    lines.append("")

    lines.append("【发送请求示例】")
    for k, v in p["examples"].items():
        lines.append(f"  {k}: {v}")
    lines.append("")

    lines.append("【服务信息】")
    for k, v in p["server"].items():
        lines.append(f"  {k}: {v}")
    return "\n".join(lines)


@app.get("/help")
def help_endpoint(fmt: str = "json"):
    """返回输入/输出格式与请求方式说明。fmt=json | text"""
    payload = _help_payload()
    if fmt == "text":
        from fastapi.responses import PlainTextResponse

        return PlainTextResponse(_payload_to_text(payload))
    return payload


if __name__ == "__main__":
    import uvicorn

    check_ffmpeg()
    _start_workers()
    uvicorn.run(
        app,
        host=_SERVER.get("host", "0.0.0.0"),
        port=int(_SERVER.get("port", 8600)),
    )
