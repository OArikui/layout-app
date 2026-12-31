/** Vite `?raw` imports used by the main process (module pack SDK source). */
declare module '*.js?raw' {
  const source: string;
  export default source;
}
