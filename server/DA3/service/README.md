# DA3-Streaming HTTP 视频服务（自研深度视频）

把 **Depth-Anything-3 模型** 封装成 HTTP 服务，输出**灰度深度视频**。
**不再使用**官方 DA3-Streaming 流程（chunk 拼接/点云 Sim3 对齐/回环闭合/点云/位姿 等全部丢弃），
只在 `depth_video.py` 里自己实现三步：抽帧 → 模型前向得逐帧深度 → 归一化灰度 → 编码视频。

- **输入**：一个原始视频文件（mp4/mov/mkv …），仅 `file` 一个字段，无任何参数
- **输出**：`output.mp4` —— **灰度深度视频**（逐帧深度 2~98 百分位归一化，H.264/yuv420p；越近越暗、越远越亮；帧率=抽帧帧率，时长与输入一致）
- **速度**：只做核心模型前向，砍掉 streaming 的 SLAM/对齐/回环/点云/位姿 → 明显更快更省

```mermaid
flowchart LR
  A[原始视频] --> B[ffmpeg 抽帧] --> C[depth_video.py<br/>Depth-Anything-3 逐 chunk 前向]
  C --> D[逐帧 depth 归一化灰度<br/>depth.gray + depth_info.json]
  D --> E[ffmpeg 编码<br/>output.mp4 灰度深度视频]
```

## 1. 目录结构

```
service/
├── app.py                  # FastAPI HTTP 服务（上传/任务队列/状态查询/下载）
├── pipeline_runner.py      # 单任务编排：抽帧→depth_video.py→灰度视频编码
├── depth_video.py          # 自研深度驱动：加载模型→逐 chunk 前向→逐帧灰度（核心实现）
├── video_utils.py          # ffmpeg/ffprobe 封装
├── service_config.yaml     # 服务配置（抽帧/GPU/chunk 等内部参数）
├── requirements.txt
├── run_server.sh           # 一键启动脚本
└── client_example.py       # 调用示例（requests）
```

任务产物存放于 `../var/jobs/<job_id>/`，到期自动清理。

## 2. 环境要求

1. 装好 Depth-Anything-3 环境并下载权重：
   ```bash
   cd ../Depth-Anything-3
   pip install -r requirements.txt -e .
   # 权重：~/models/DA3/LARGE-1.1/ 下含 model.safetensors + config.json（在 service_config.yaml 指定目录）
   ```
2. 安装 ffmpeg / ffprobe（加入 PATH）
3. 安装服务依赖：
   ```bash
   cd service && pip install -r requirements.txt
   ```

## 3. 启动

```bash
cd service
python app.py                 # 读取 service_config.yaml，监听 0.0.0.0:8600
# 或
bash run_server.sh
```

环境变量：`DA3_SVC_CONFIG`、`DA3_SVC_PORT`、`DA3_REPO_ROOT`、`DA3_JOBS_ROOT`、`DA3_GPU_ID`。

启动预加载（`da3.preload_on_start: true`，默认开）：用 3 帧合成画面跑一次真实前向，
把模型加载进显存并 **fail-fast** 校验权重/CUDA/显存；`GET /health` 的 `preload.state` 查询（running/ok/failed）。

## 4. HTTP 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 健康检查（含 `preload` 预加载状态） |
| GET | `/help` | 输入/输出说明（`?fmt=text` 纯文本） |
| POST | `/api/video/process` | 上传原始视频（仅 `file` 字段），创建任务 |
| GET | `/api/jobs` | 任务列表 |
| GET | `/api/jobs/{id}` | 任务状态/进度/结果 |
| GET | `/api/jobs/{id}/log` | 任务日志 |
| GET | `/api/jobs/{id}/artifacts` | 产物列表 |
| GET | `/api/jobs/{id}/download` | 下载输出视频（灰度深度视频）；`?artifact=depth_raw` 取调试产物 |
| DELETE | `/api/jobs/{id}` | 取消并删除任务 |

```bash
# 上传
curl -X POST http://127.0.0.1:8600/api/video/process -F "file=@./demo.mp4"
# 轮询
curl http://127.0.0.1:8600/api/jobs/<job_id>
# 下载灰度深度视频
curl -OJ "http://127.0.0.1:8600/api/jobs/<job_id>/download"
```

调试产物（`?artifact=`）：`depth_raw`（逐帧 uint8 灰度原始字节）、`depth_info`（W/H/N 元信息）。

## 5. 关键配置（service_config.yaml）

- `da3.gpu_id`：GPU 卡池；`da3.chunk_size`：模型前向批量（控显存/吞吐）。
- `video.input_fps` / `max_fps` / `extract_scale`：抽帧参数（输出视频帧率 = 实际抽帧帧率，时长与输入一致）。
- `video.output_mode`：`depth_video`（默认，灰度深度视频）| `original`（全彩原视频重编码，旧契约）。
- `video.video_crf` / `video_preset`：x264 质量/速度。
- `server.keep_job_hours` / `max_upload_mb` / `worker_concurrency`。
- `cleanup.keep_image_frames` / `keep_da3_results`：中间数据保留。

## 6. 常见问题

- `Missing depth weights`：`weights_dir` 下缺 `model.safetensors` / `config.json`，先下载权重。
- `ffmpeg not found`：安装 ffmpeg 并加入 PATH。
- 显存不足：调小 `da3.chunk_size`。
- 任务卡在 queued：并发已满，等前面任务结束。
