declare module '*.css';

// Vite "?url" imports return the served URL of the file.
declare module '*?url' {
  const url: string;
  export default url;
}
