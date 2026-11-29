import { fileURLToPath } from 'node:url';
import { configDefaults, defineConfig } from 'vitest/config';
import { loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const appRoot = fileURLToPath(new URL('.', import.meta.url));
const FIREBASE_CONFIG_KEYS = [
  'FIREBASE_API_KEY',
  'FIREBASE_AUTH_DOMAIN',
  'FIREBASE_PROJECT_ID',
  'FIREBASE_APP_ID',
] as const;

export default defineConfig(({ mode }) => {
  const rootEnv = loadEnv(mode, repoRoot, '');
  const appEnv = loadEnv(mode, appRoot, '');
  const firebaseDefine = Object.fromEntries(
    FIREBASE_CONFIG_KEYS.map((key) => [
      `import.meta.env.VITE_${key}`,
      JSON.stringify(
        appEnv[`VITE_${key}`] ??
          appEnv[`NEXT_PUBLIC_${key}`] ??
          rootEnv[`VITE_${key}`] ??
          rootEnv[`NEXT_PUBLIC_${key}`] ??
          '',
      ),
    ]),
  );

  return {
    plugins: [react()],
    define: firebaseDefine,
    resolve: {
      alias: {
        '@examnexus/shared': fileURLToPath(
          new URL('../../packages/shared/src/index.ts', import.meta.url),
        ),
      },
    },
    server: { port: 5173 },
    test: {
      exclude: [...configDefaults.exclude, 'e2e/**'],
      environment: 'jsdom',
      globals: true,
      setupFiles: ['./src/test/setup.ts'],
      css: false,
    },
  };
});
