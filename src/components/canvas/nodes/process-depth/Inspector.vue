<script setup>
import InspSection from '../../insp/InspSection.vue';
import InspHint from '../../insp/InspHint.vue';
import InspLinks from '../../insp/InspLinks.vue';

defineProps({
  node: { type: Object, required: true },
  ports: { type: Object, required: true },
  portOn: { type: Function, required: true }
});
</script>

<template>
  <InspSection title="深度视频">
    <InspHint>速度优先：点「预处理」先快速探测 DA3 深度服务 ——
在线时走**快速深度模式**（只跑逐帧深度，砍掉对齐/回环/点云/位姿），输出**灰度深度视频**（越近越暗、越远越亮）；离线/超时时瞬时直通登记参考，秒级完成。
完成后输出视频自动登记为参考，可在节点上直接播放查看，也可再接「视频生成·视频」端口作为引导参考。</InspHint>
  </InspSection>
  <InspSection title="接线">
    <InspLinks :node="node" :ports="ports" :port-on="portOn" />
  </InspSection>
  <InspHint>点「预处理」：立即完成并缓存，播放器查看灰度深度视频；
点顶部「运行工作流」：若已预处理会直接复用，随后「视频生成」若连了它的输出，会把它当作视频参考参与引导生成。</InspHint>
</template>
