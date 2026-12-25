import {defineConfig} from 'vite';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('.',import.meta.url));
export default defineConfig({root,publicDir:'public',build:{outDir:'profile-dist',emptyOutDir:true,rollupOptions:{input:fileURLToPath(new URL('./profile.html',import.meta.url))}}})
