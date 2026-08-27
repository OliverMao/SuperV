"""自研深度视频驱动 —— 不再使用官方 DA3-Streaming 流程。

只保留实现「灰度深度视频」必需的三步：
  1. 从权重目录加载 Depth-Anything-3 模型（depth_anything_3.api.DepthAnything3）
  2. 按 chunk 对抽帧图片做模型前向，得到逐帧 metric depth
  3. 逐帧归一化为 uint8 灰度，写入原始灰度字节文件 → 由 pipeline 用 ffmpeg 编码成灰度深度视频

丢弃官方 streaming 的全部复杂度：chunk 拼接(SLAM)、点云 Sim3 对齐、
回环闭合(SALAD/Sim3 优化)、点云、位姿/内参保存、Apply alignment。

用法（由 pipeline_runner 调用，也可手动调试）：
    python depth_video.py --image_dir <帧目录> --weights_dir <权重目录> \
        --out_raw <灰度原始文件> --out_info <info.json> \
        [--chunk 16] [--gpu 0] [--repo_root <Depth-Anything-3 仓库根>]
"""

from __future__ import annotations

import argparse
import gc
import glob
import json
import os
import sys
import time

# CUDA_VISIBLE_DEVICES 必须在 torch 首次导入前设置（子进程内固定物理卡）
def _set_cuda_device(gpu: str) -> None:
    if gpu:
        os.environ.setdefault("CUDA_VISIBLE_DEVICES", str(gpu))


def _setup_repo_path(repo_root: str):
    """把仓库 src/ 加入 sys.path（若 depth_anything_3 未 pip 安装）。"""
    if not repo_root:
        return
    repo_root = os.path.abspath(repo_root)
    src_dir = os.path.join(repo_root, "src")
    if os.path.isdir(src_dir):
        sys.path.insert(0, src_dir)


def _load_model(weights_dir: str, device: str):
    import torch
    from safetensors.torch import load_file
    from depth_anything_3.api import DepthAnything3

    config_path = os.path.join(weights_dir, "config.json")
    model_path = os.path.join(weights_dir, "model.safetensors")
    if not (os.path.isfile(config_path) and os.path.isfile(model_path)):
        raise RuntimeError(
            f"[depth] weights missing under {weights_dir} "
            "(need config.json + model.safetensors)"
        )
    with open(config_path, encoding="utf-8") as f:
        model_cfg = json.load(f)
    model = DepthAnything3(**model_cfg)
    model.load_state_dict(load_file(model_path), strict=False)
    model.eval()
    model.to(device)
    print(f"[depth] model loaded from {weights_dir}", flush=True)
    return model, torch


def _normalize_gray(depth) -> bytes:
    """单帧 depth → 灰度字节（2~98 百分位归一化，uint8）。"""
    import numpy as np

    d = np.asarray(depth, dtype=np.float32)
    lo, hi = np.percentile(d, (2.0, 98.0))
    if hi - lo < 1e-6:
        hi = lo + 1e-6
    g = np.clip((d - lo) / (hi - lo), 0.0, 1.0)
    return (g * 255.0).astype(np.uint8).tobytes()


def main() -> None:
    ap = argparse.ArgumentParser(description="self-implemented depth -> grayscale video")
    ap.add_argument("--image_dir", required=True)
    ap.add_argument("--weights_dir", required=True)
    ap.add_argument("--out_raw", required=True)
    ap.add_argument("--out_info", required=True)
    ap.add_argument("--chunk", type=int, default=16)
    ap.add_argument("--gpu", default="0")
    ap.add_argument("--repo_root", default="")
    args = ap.parse_args()

    _set_cuda_device(args.gpu)
    _setup_repo_path(args.repo_root)

    import numpy as np
    import torch

    imgs = sorted(
        glob.glob(os.path.join(args.image_dir, "*.jpg"))
        + glob.glob(os.path.join(args.image_dir, "*.png"))
    )
    if not imgs:
        raise RuntimeError(f"[depth] no frames found under {args.image_dir}")
    n = len(imgs)
    chunk = max(1, args.chunk)

    device = "cuda" if torch.cuda.is_available() else "cpu"
    cap = torch.cuda.get_device_capability()[0] if device == "cuda" else 0
    dtype = torch.bfloat16 if cap >= 8 else (torch.float16 if device == "cuda" else torch.float32)
    print(f"[depth] {n} frames, device={device}, chunk={chunk}, dtype={dtype}", flush=True)

    model, torch = _load_model(args.weights_dir, device)

    out_dir = os.path.dirname(args.out_raw) or "."
    os.makedirs(out_dir, exist_ok=True)
    H = W = None
    written = 0
    t0 = time.time()

    with open(args.out_raw, "wb") as fo:
        for start in range(0, n, chunk):
            chunk_paths = imgs[start : start + chunk]
            torch.cuda.empty_cache()
            ref_strategy = os.environ.get("DA3_REF_VIEW", "saddle_balanced")
            with torch.no_grad():
                with torch.cuda.amp.autocast(dtype=dtype):
                    preds = model.inference(chunk_paths, ref_view_strategy=ref_strategy)
            depth = np.squeeze(preds.depth)  # [N,H,W]（N=1 时 [H,W]）
            if depth.ndim == 2:
                frames = [depth]
            else:
                frames = list(depth)
            for d in frames:
                if H is None:
                    H, W = d.shape
                fo.write(_normalize_gray(d))
                written += 1
            print(f"[Progress]: {written}/{n}", flush=True)
            del preds
            gc.collect()
            if device == "cuda":
                torch.cuda.empty_cache()

    if H is None:
        raise RuntimeError("[depth] produced no depth frames")

    info = {
        "width": int(W),
        "height": int(H),
        "n": written,
        "seconds": round(time.time() - t0, 2),
    }
    with open(args.out_info, "w", encoding="utf-8") as f:
        json.dump(info, f)

    print(
        f"[depth] wrote {written} gray frames ({W}x{H}) -> {args.out_raw} in {info['seconds']}s",
        flush=True,
    )
    del model
    if device == "cuda":
        torch.cuda.empty_cache()
    gc.collect()


if __name__ == "__main__":
    main()
