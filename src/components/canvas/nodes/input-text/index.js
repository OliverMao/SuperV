import { ChatboxEllipsesOutline } from '@vicons/ionicons5';
import NodeView from './NodeView.vue';
// 文本节点无需独立属性面板时，可省略 inspector；这里提供最简属性
import TextInspector from './Inspector.vue';

export default {
  id: 'prompt',
  group: 'basic',
  order: 10,
  meta: {
    label: '文本',
    icon: ChatboxEllipsesOutline,
    tag: '输入',
    desc: '描述要生成的视频内容',
    w: 272, h: 172
  },
  inputs: [],
  outputs: [{ key: 'out', label: '文本' }],
  link: { 'prompt.out': ['process-generate:prompt'] },
  data: () => ({ text: '' }),
  view: NodeView,
  inspector: TextInspector
};
