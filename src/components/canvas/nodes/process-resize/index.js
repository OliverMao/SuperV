import { ResizeOutline } from '@vicons/ionicons5';
import NodeView from './NodeView.vue';
import Inspector from './Inspector.vue';

export default {
  id: 'resize',
  group: 'pro',
  order: 30,
  meta: {
    label: '尺寸调整',
    icon: ResizeOutline,
    tag: '图像',
    desc: '调整参考图分辨率',
    w: 236, h: 152
  },
  inputs: [{ key: 'image', label: '图像' }],
  outputs: [{ key: 'image', label: '图像' }],
  link: {
    'resize.image': ['generate.image', 'resize.image', 'color.image']
  },
  data: () => ({ width: 512, height: 512 }),
  view: NodeView,
  inspector: Inspector
};
