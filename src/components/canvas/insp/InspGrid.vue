<template>
  <div class="ib-grid"><slot /></div>
</template>

<style scoped>
.ib-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px 6px; }
</style>
