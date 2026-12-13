/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SWARM_API_KEY?: string;
  readonly VITE_DEMO_AUTH?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
