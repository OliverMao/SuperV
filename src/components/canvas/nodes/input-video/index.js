import { VideocamOutline } from '@vicons/ionicons5';
import NodeView from './NodeView.vue';
import Inspector from '../input-image/Inspector.vue';

export default {
  id: 'video',
  group: 'basic',
  order: 21,
  meta: {
    label: '视频参考',
    icon: VideocamOutline,
    tag: '输入',
    desc: '参考视频片段',
    w: 274, h: 224
  },
  inputs: [],
  outputs: [{ key: 'out', label: '视频' }],
  link: { 'video.out': ['generate.video', 'depth.video'] },
  data: () => ({ files: [] }),
  view: NodeView,
  inspector: Inspector
};
