// 目标浏览器还没有资源释放的标准接口（ADR 0023）；类定义 [Symbol.dispose] 时就要用到，必须最先执行
import 'core-js/es/symbol/dispose';
import 'core-js/es/disposable-stack';
import 'element-plus/dist/index.css';
import './styles/index.scss';
import { VueQueryPlugin } from '@tanstack/vue-query';
import { createApp } from 'vue';
import { App } from './App';
import { setupHttp } from './http';
import { setupMapPreload } from './map-preload';
import { setupPagePreload } from './page-preload';
import { pinia } from './pinia';
import { queryClient } from './query-client';
import { navigationRecovery, router } from './router';
import { loadCurrentMapPage } from './router/routes';
import { setupSessionSync } from './session-sync';

setupHttp(router);
// 在 router 安装之前登记：首次导航到登录页时也要安排预加载
setupMapPreload(router, loadCurrentMapPage);
// 第一个页面加载完后空闲时预加载各页面的分块：点菜单时不再排在地图瓦片后面下载（ADR 0184）
setupPagePreload(router);

// pinia 要先于 router 安装：安装 router 时就开始首次导航，路由守卫里会用到 store
const app = createApp(App, { recovery: navigationRecovery });
app.onUnmount(navigationRecovery.dispose);
app.use(pinia).use(VueQueryPlugin, { queryClient }).use(router).mount('#app');
// 在 pinia 安装之后：它会立即取用 session store
setupSessionSync(router);
