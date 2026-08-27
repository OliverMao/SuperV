import { ScanOutline } from '@vicons/ionicons5';
import NodeView from './NodeView.vue';
import Inspector from './Inspector.vue';

// 深度视频节点：参考视频 → 灰度深度视频（快速深度模式：只跑逐帧深度，砍点对齐/回环/点云/位姿）
// 运行方式：工作流「运行工作流」会先跑深度节点（提交 /api/depth/generate + 轮询 /api/depth/tasks/:id），
//           结果（灰度深度视频，帧率=抽帧帧率）自动登记为参考并写入 node.data.files（kind=video），
//           可再接「深度视频输出 → 视频生成·视频」端口作为引导参考参与后续生成。
export default {
  id: 'depth',
  group: 'pro',
  order: 41,
  meta: {
    label: '深度视频',
    icon: ScanOutline,
    tag: '处理',
    desc: '参考视频 → 灰度深度视频（快速，可预览，可作引导参考）',
    w: 300, h: 252
  },
  inputs: [{ key: 'video', label: '视频' }],
  outputs: [{ key: 'result', label: '深度视频' }],
  link: { 'depth.result': ['output.video', 'generate.video'] },
  data: () => ({
    status: '',                    // '' 待运行 | running/queued | done | error
    progress: 0,
    message: '',
    resultUrl: '',                 // 输出视频（= 灰度深度视频）交付地址
    meta: '',
    files: []                      // 完成后写入 { id, kind:'video', ... }：作为引导参考供「视频生成」取用
  }),
  view: NodeView,
  inspector: Inspector
};
