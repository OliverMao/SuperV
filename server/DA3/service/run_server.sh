#!/usr/bin/env bash
# 启动 DA3 视频处理 HTTP 服务（生产环境建议加 --workers 由外部进程管理器/GPU 卡数决定）


set -euo pipefail
cd "$(dirname "$0")"

source /workspace/s/yuanc/jzy/VideoCam/DA3/Depth-Anything-3/.venv/bin/activate

PORT="${DA3_SVC_PORT:-$(python3 - <<'PY'
import yaml
try:
    c = yaml.safe_load(open("service_config.yaml"))
    print(c.get("server", {}).get("port", 8600))
except Exception:
    print(8600)
PY
)}"

echo "==> DA3 video service on 0.0.0.0:${PORT}"
exec python3 -m uvicorn app:app --host 0.0.0.0 --port "${PORT}"
