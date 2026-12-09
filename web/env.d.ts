declare module '*.css';

interface ImportMetaEnv {
  // Mapbox public (pk.) token, from src/.env at build time.
  readonly VITE_MAPBOX_TOKEN: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}

// Vite "?url" imports return the served URL of the file.
// Vite "?raw" imports return the file's text.
declare module '*?raw' {
  const text: string;
  export default text;
}

declare module '*?url' {
  const url: string;
  export default url;
}
