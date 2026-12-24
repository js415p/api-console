import { defineConfig } from 'vite';

export default defineConfig({
  root: import.meta.dirname,
  // 콘솔은 인라인 스크립트와 외부 주소를 막아 두었다. 모두 별도 파일로 만든다.
  build: { outDir: '../dist/web', emptyOutDir: true, assetsInlineLimit: 0, modulePreload: false },
});
