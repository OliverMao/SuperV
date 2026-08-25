import { ImageOutline } from '@vicons/ionicons5';
import NodeView from './NodeView.vue';
import Inspector from './Inspector.vue';

export default {
  id: 'image',
  group: 'basic',
  order: 20,
  meta: {
    label: '图像参考',
    icon: ImageOutline,
    tag: '输入',
    desc: '一张或多张参考图像',
    w: 262, h: 214
  },
  inputs: [],
  outputs: [{ key: 'out', label: '图像' }],
  link: {
    'image.out': ['generate.image', 'resize.image', 'color.image']
  },
  data: () => ({ files: [] }),
  view: NodeView,
  inspector: Inspector
};
