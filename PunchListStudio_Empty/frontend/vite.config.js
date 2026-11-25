import {defineConfig} from 'vite';
export default defineConfig({test:{environment:'jsdom',setupFiles:['./src/__tests__/setup.js'],include:['src/**/*.test.js'],css:false},server:{port:5173,proxy:{'/api':{target:'http://127.0.0.1:3000',changeOrigin:true}}}});
