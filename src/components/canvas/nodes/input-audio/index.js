import { MusicalNotesOutline } from '@vicons/ionicons5';
import NodeView from '../input-image/NodeView.vue';
import Inspector from '../input-image/Inspector.vue';

export default {
  id: 'audio',
  group: 'basic',
  order: 22,
  meta: {
    label: '音频参考',
    icon: MusicalNotesOutline,
    tag: '输入',
    desc: '参考音频片段',
    w: 262, h: 190
  },
  inputs: [],
  outputs: [{ key: 'out', label: '音频' }],
  link: { 'audio.out': ['generate.audio'] },
  data: () => ({ files: [] }),
  view: NodeView,
  inspector: Inspector
};
