import { SparklesOutline } from '@vicons/ionicons5';
import NodeView from './NodeView.vue';
import Inspector from './Inspector.vue';

export default {
  id: 'generate',
  group: 'basic',
  order: 40,
  meta: {
    label: '视频生成',
    icon: SparklesOutline,
    tag: '处理',
    desc: '聚合输入，生成成片',
    w: 278, h: 252
  },
  inputs: [
    { key: 'prompt', label: '文本' },
    { key: 'image', label: '图像' },
    { key: 'video', label: '视频' },
    { key: 'audio', label: '音频' }
  ],
  outputs: [{ key: 'result', label: '成片' }],
  link: { 'generate.result': ['output.video'] },
  data: () => ({ mode: 'auto', resolution: '1080p', aspectRatio: '16:9', quality: '快速', duration: 5 }),
  view: NodeView,
  inspector: Inspector
};
