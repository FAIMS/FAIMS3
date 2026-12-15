import {defineConfig} from 'vite';
import {resolve} from 'path';
import react from '@vitejs/plugin-react-swc';

// https://vite.dev/config/
export default defineConfig(({command}) => {
  if (command === 'serve') {
    // Dev server configuration - serves src/index.tsx as test app
    return {
      plugins: [react({jsxImportSource: '@emotion/react'})],
      root: '.',
      build: {
        sourcemap: 'inline',
      },
    };
  } else {
    // Build configuration - builds lib/index.ts as library
    return {
      plugins: [react({jsxImportSource: '@emotion/react'})],
      build: {
        emptyOutDir: false, // don't remove tsc artifacts
        lib: {
          entry: resolve(import.meta.dirname, 'lib/index.ts'),
          formats: ['es'],
          fileName: 'index',
        },
        rolldownOptions: {
          external: [
            'react',
            'react-dom',
            'react/jsx-runtime',
            '@emotion/react',
            '@emotion/styled',
            '@mui/material',
            '@mui/icons-material',
            '@tanstack/react-form',
            '@tanstack/react-query',
            '@faims3/data-model',
            'dompurify',
            'markdown-it',
            'zod',
            '@capacitor-community/exif',
            '@capacitor/camera',
            '@capacitor/geolocation',
            '@capacitor/core',
          ],
        },
      },
    };
  }
});
