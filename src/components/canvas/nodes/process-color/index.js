import { ColorPaletteOutline } from '@vicons/ionicons5';
import NodeView from './NodeView.vue';
import Inspector from './Inspector.vue';

export default {
  id: 'color',
  group: 'pro',
  order: 31,
  meta: {
    label: '色彩调整',
    icon: ColorPaletteOutline,
    tag: '图像',
    desc: '调节亮度/对比度/饱和度',
    w: 236, h: 178
  },
  inputs: [{ key: 'image', label: '图像' }],
  outputs: [{ key: 'image', label: '图像' }],
  link: {
    'color.image': ['generate.image', 'resize.image', 'color.image']
  },
  data: () => ({ brightness: 100, contrast: 100, saturation: 100 }),
  view: NodeView,
  inspector: Inspector
};
