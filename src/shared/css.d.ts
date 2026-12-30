/**
 * @file css.d.ts
 * @brief Типы текстовых стилей и встроенных значков, которые загружает esbuild.
 */
declare module '*.css' {
  const css: string
  export default css
}
declare module '*.ico' {
  const url: string
  export default url
}
