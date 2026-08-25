import { PlayCircleOutline } from '@vicons/ionicons5';
import NodeView from './NodeView.vue';
import Inspector from './Inspector.vue';

export default {
  id: 'output',
  group: 'basic',
  order: 50,
  meta: {
    label: '输出',
    icon: PlayCircleOutline,
    tag: '输出',
    desc: '展示生成结果',
    w: 294, h: 240
  },
  inputs: [{ key: 'video', label: '成片' }],
  outputs: [],
  link: {},
  data: () => ({ resultUrl: '', meta: '' }),
  view: NodeView,
  inspector: Inspector
};
