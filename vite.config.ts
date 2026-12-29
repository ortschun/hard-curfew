import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    port: 5173,
  },
  plugins: [
    {
      name: 'emit-license',
      generateBundle() {
        for (const fileName of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) {
          this.emitFile({
            type: 'asset',
            fileName,
            source: readFileSync(resolve(__dirname, fileName), 'utf8'),
          });
        }
      },
    },
  ],
});
