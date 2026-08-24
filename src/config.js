// ===== 模式定义 =====
// 两个 DiT：
//   FL2VA  —— task: t2va（纯文本）/ fl2va（文本 + 首尾帧）
//   Ref2VA —— task: ref2va（文本 + 全模态参考：图/视频/音频，有序）
export const MODES = {
  t2va:        { label: '单文本',   dit: 'FL2VA', task: 't2va',   hint: '纯 Prompt 生成（FL2VA·t2va，无参考）', accept: '', kinds: [] },
  first_frame: { label: '首图',     dit: 'FL2VA', task: 'fl2va',  hint: '以 1 张图作为首帧参考（FL2VA·fl2va）', accept: 'image/*', kinds: ['image'] },
  first_last:  { label: '首尾图',   dit: 'FL2VA', task: 'fl2va',  hint: '首帧 + 尾帧共 2 张图（FL2VA·fl2va）', accept: 'image/*', kinds: ['image'] },
  image:       { label: '图像',     dit: 'Ref2VA', task: 'ref2va', hint: '1 张或多张图（Ref2VA·ref2va，按顺序）', accept: 'image/*', kinds: ['image'] },
  image_audio: { label: '图像+音频', dit: 'Ref2VA', task: 'ref2va', hint: '图像 + 音频参考（Ref2VA·ref2va）', accept: 'image/*,audio/*', kinds: ['image', 'audio'] },
  video:       { label: '视频',     dit: 'Ref2VA', task: 'ref2va', hint: '视频参考（Ref2VA·ref2va）', accept: 'video/*', kinds: ['video'] },
  mixed:       { label: '混合',     dit: 'Ref2VA', task: 'ref2va', hint: '图/视频/音频混选（Ref2VA·ref2va）', accept: 'image/*,video/*,audio/*', kinds: ['image', 'video', 'audio'] }
};
export const MODE_ORDER = ['t2va', 'first_frame', 'first_last', 'image', 'image_audio', 'video', 'mixed'];

// ===== 分辨率（定义短边，与比例组合算宽高） =====
export const RESOLUTIONS = { '2K': 1440, '1080p': 1080, '720p': 720, '480p': 480 };

// ===== 参考数量上限（按类型，超出部分在上传时丢弃） =====
export const REF_LIMITS = { image: 9, video: 3, audio: 3 };

// ===== 质量（对应推理步数） =====
export const QUALITIES = { '最高质量': 50, '中等质量': 25, '低质量': 5 };

// ===== 比例 =====
export const ASPECTS = {
  '16:9': { w: 16, h: 9,  short: '16:9', label: '16:9（横屏）' },
  '9:16': { w: 9,  h: 16, short: '9:16', label: '9:16（竖屏）' },
  '1:1':  { w: 1,  h: 1,  short: '1:1',  label: '1:1（方形）' },
  '4:3':  { w: 4,  h: 3,  short: '4:3',  label: '4:3' },
  '3:4':  { w: 3,  h: 4,  short: '3:4',  label: '3:4' },
  '21:9': { w: 21, h: 9,  short: '21:9', label: '21:9（超宽）' }
};

// 短边 = 分辨率，长边按比例计算（四舍五入取偶数）
export function computeSize(resKey, aspectKey) {
  const short = RESOLUTIONS[resKey] || 720;
  const a = ASPECTS[aspectKey] || ASPECTS['16:9'];
  const long = Math.round(short * (Math.max(a.w, a.h) / Math.min(a.w, a.h)) / 2) * 2;
  return a.w >= a.h ? { width: long, height: short } : { width: short, height: long };
}

// ===== 模板卡片（模仿即梦首页推荐） =====
// 封面用多层渐变模拟真实摄影场景，不使用 emoji
const TPL_COVERS = {
  t2va: `radial-gradient(120% 90% at 70% 18%, rgba(255,214,150,.28), transparent 55%),
          repeating-linear-gradient(90deg, rgba(62,34,14,.92) 0 26px, rgba(96,58,26,.85) 26px 32px, rgba(38,21,10,.96) 32px 58px),
          linear-gradient(180deg, #4a2c12, #241208)`,
  first_last: `radial-gradient(55% 42% at 50% 30%, rgba(255,255,255,.55), transparent 62%),
          radial-gradient(110% 100% at 50% 105%, rgba(16,36,80,.9), transparent 72%),
          linear-gradient(168deg, #232c46, #101528)`,
  image: `radial-gradient(48% 38% at 50% 24%, rgba(255,196,212,.5), transparent 62%),
          radial-gradient(110% 100% at 50% 105%, rgba(84,12,42,.88), transparent 72%),
          linear-gradient(164deg, #4c1732, #1e0812)`
};

export const TEMPLATES = [
  {
    mode: 't2va', tag: '图片/视频', title: '文本生视频',
    desc: '用文字描述生成带音频的视频短片',
    coverStyle: `background:${TPL_COVERS.t2va};`,
    glyph: '',
    prompt: '一只橘猫在窗台上晒太阳，午后光线柔和，镜头缓缓推近，微风拂过窗帘'
  },
  {
    mode: 'first_last', tag: '图片/视频', title: '首尾帧图生视频',
    desc: '以首帧 + 尾帧图像生成过渡短片',
    coverStyle: `background:${TPL_COVERS.first_last};`,
    glyph: '',
    prompt: '以首帧与尾帧图像为边界生成过渡视频，保持主体与光影一致'
  },
  {
    mode: 'image', tag: '图片/视频', title: '多图参考',
    desc: '按有序图像参考生成连贯视频',
    coverStyle: `background:${TPL_COVERS.image};`,
    glyph: '',
    prompt: '按参考图顺序生成视频，保持构图与风格连贯'
  }
];
