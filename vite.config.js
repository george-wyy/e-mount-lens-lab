import { rmSync } from 'node:fs';
import { resolve } from 'node:path';

// 换焦段 loads onnxruntime's .wasm from jsDelivr at run time (transformers.js default), so the copy Vite would emit
// (27 MB, over Cloudflare Pages' 25 MiB per-file limit) is dropped; public/ml (local dev copy of the depth model) too.
export default {
  plugins: [
    {
      name: 'refocal-trim',
      apply: 'build',
      generateBundle(_, bundle) {
        for (const k of Object.keys(bundle)) if (k.endsWith('.wasm')) delete bundle[k];
      },
      closeBundle() {
        rmSync(resolve('dist/ml'), { recursive: true, force: true });
      },
    },
  ],
};
