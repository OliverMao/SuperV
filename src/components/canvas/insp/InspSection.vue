<script setup>
defineProps({ title: String });
</script>

<template>
  <div class="ib-sec">
    <div v-if="title" class="ib-sec-title">
      {{ title }}<slot name="extra" />
    </div>
    <slot />
  </div>
</template>

<style scoped>
.ib-sec { display: flex; flex-direction: column; gap: 9px; }
.ib-sec-title {
  font-size: 11px; font-weight: 700; color: var(--text4);
  display: flex; align-items: center; justify-content: space-between;
}
.ib-sec-title :deep(em) { font-style: normal; font-size: 9.5px; color: var(--text6); font-weight: 400; }
</style>
