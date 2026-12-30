/**
 * @file build.mjs
 * @brief Собирает основной процесс, два изолированных preload и локальную страницу настроек.
 */

import { copyFile, mkdir, rm } from 'node:fs/promises'
import { build } from 'esbuild'

await rm('dist', { recursive: true, force: true })
await mkdir('dist/settings', { recursive: true })
await mkdir('dist/assets', { recursive: true })

const options = { bundle: true, logLevel: 'info', target: 'es2023' }
await Promise.all([
  build({
    ...options,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    entryPoints: { main: 'src/main/index.ts' },
    outdir: 'dist',
    outExtension: { '.js': '.cjs' }
  }),
  build({
    ...options,
    platform: 'browser',
    format: 'cjs',
    external: ['electron'],
    loader: { '.css': 'text', '.ico': 'dataurl' },
    outdir: 'dist',
    outExtension: { '.js': '.cjs' },
    entryPoints: { 'nova-preload': 'src/preload/nova.ts', 'settings-preload': 'src/preload/settings.ts' }
  }),
  build({
    ...options,
    platform: 'browser',
    format: 'esm',
    entryPoints: ['src/settings/index.ts'],
    outfile: 'dist/settings/index.js'
  }),
  ...['style.css', 'index.html'].map(file => copyFile(`src/settings/${file}`, `dist/settings/${file}`)),
  ...['icon.png', 'icon.ico', 'tray.png', 'trayTemplate.png', 'trayTemplate@2x.png'].map(file =>
    copyFile(`assets/${file}`, `dist/assets/${file}`)
  )
])
