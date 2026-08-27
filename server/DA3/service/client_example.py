"""Minimal HTTP client for the DA3-Streaming video service.

简单契约：上传原始视频 -> 轮询状态 -> 下载输出视频（灰度深度视频）。

Usage:
    python client_example.py input.mp4 [--server http://127.0.0.1:8600] [--out out.mp4]
"""

from __future__ import annotations

import argparse
import sys
import time

import requests


def main():
    ap = argparse.ArgumentParser(description="DA3 video service client")
    ap.add_argument("video", help="input video file（原始视频）")
    ap.add_argument("--server", default="http://127.0.0.1:8600", help="service base URL")
    ap.add_argument("--out", default=None, help="where to save the output video")
    ap.add_argument("--poll", type=float, default=3.0, help="status poll interval (s)")
    args = ap.parse_args()

    base = args.server.rstrip("/")

    # 1. upload（仅 file 一个字段，无其他参数）
    with open(args.video, "rb") as f:
        print(f"uploading {args.video} ...")
        r = requests.post(
            f"{base}/api/video/process",
            files={"file": (args.video.split("/")[-1], f, "video/mp4")},
            timeout=600,
        )
    r.raise_for_status()
    job_id = r.json()["job_id"]
    print(f"=> job_id: {job_id}")

    # 2. poll status
    while True:
        st = requests.get(f"{base}/api/jobs/{job_id}", timeout=30).json()
        print(f"\r[{st['state']:9s}] {st['progress']:5.1f}%  {st['message']}",
              end="", flush=True)
        if st["state"] in ("done", "failed", "cancelled"):
            print()
            break
        time.sleep(args.poll)

    if st["state"] != "done":
        print("job did not finish successfully:", st.get("error"))
        log = requests.get(f"{base}/api/jobs/{job_id}/log", timeout=30).json().get("log", [])
        print("\n".join(log[-40:]))
        sys.exit(1)

    # 3. download output video（灰度深度视频，帧率=抽帧帧率）
    out = args.out or f"{job_id}.mp4"
    dl = requests.get(f"{base}/api/jobs/{job_id}/download", stream=True, timeout=600)
    dl.raise_for_status()
    with open(out, "wb") as f:
        for chunk in dl.iter_content(chunk_size=1 << 20):
            f.write(chunk)
    print(f"saved grayscale depth video -> {out}")

    # 4. (可选) 3D 重建附加产物列表（调试用）
    arts = requests.get(f"{base}/api/jobs/{job_id}/artifacts", timeout=30).json()["artifacts"]
    print("\navailable artifacts (optional, for debugging):")
    for a in arts:
        print(f"  - {a['name']:28s} {a['size'] if a['size'] is not None else '-'} bytes  {a['url']}")


if __name__ == "__main__":
    main()
