import vueJsx from '@vitejs/plugin-vue-jsx';
import { iconsPlugin } from '@mx/icons/tools';
import { loadEnv, normalizePath } from 'vite';
import { viteStaticCopy } from 'vite-plugin-static-copy';
// 与 vite 的 defineConfig 相同，只是类型里多了 test 字段
import { configDefaults, defineConfig } from 'vitest/config';
import { browserTestOptions } from '../../vitest.shared.ts';
import { buildOutputPlugin } from './tools/build-output/vite-plugin.ts';
import { iconsPaths } from './tools/icons/paths.ts';
import { localPath } from './tools/local-files/paths.ts';
import { localFilesPlugin } from './tools/local-files/vite-plugin.ts';
import { runtimeConfigDevPlugin } from './tools/runtime-config/vite-plugin.ts';
import { titleOutlineConfig } from './tools/system-title/paths.ts';
import { systemTitlePlugin } from './tools/system-title/vite-plugin.ts';
import { thirdPartyNoticesPlugin } from './tools/third-party-notices/vite-plugin.ts';

// 包的入口都是 src/index.ts，分块默认会叫 src；换成包名（如 map-three），产物里才认得出
function chunkName({ moduleIds, name }: { moduleIds: string[]; name: string }): string {
  if (name !== 'src') {
    return name;
  }
  for (const id of moduleIds) {
    const packageName = /\/packages\/([^/]+)\/src\/index\.ts$/.exec(normalizePath(id))?.[1];
    if (packageName) {
      return packageName;
    }
  }
  return name;
}

export default defineConfig(({ mode }) => {
  // 前缀参数传空字符串，才能读到不带 VITE_ 前缀的 PROXY_TARGET；它只在这里使用，不会进入前端代码
  const env = loadEnv(mode, process.cwd(), '');
  const apiBaseUrl = env.VITE_API_BASE_URL;
  const aiApiBaseUrl = env.VITE_AI_API_BASE_URL;

  // 这两个插件会改动源文件（生成标题轮廓、规范化图标）；测试只检查已提交的结果，不启用
  const generators =
    mode === 'test'
      ? []
      : [
          systemTitlePlugin(titleOutlineConfig(process.cwd(), env.VITE_APP_TITLE)),
          iconsPlugin(iconsPaths(process.cwd()))
        ];

  // 资源的最小显示级别复制到产物根目录，部署时换这个文件就能改（ADR 0137）
  const staticFiles = viteStaticCopy({
    targets: [
      {
        src: 'src/shared/resource-catalog/resource-min-zooms.json',
        dest: '.',
        rename: { stripBase: 3 }
      }
    ]
  });

  // 模型、服务器底图和原型不入库、不进产物，开发时从 local/ 提供，地址和线上一致（ADR 0141）；
  // 设了 YZT_3DT_PROXY 时模型改由那台服务器提供（在显卡机器上看只在服务器上的模型，见 docs/config/local-files.md），
  // 设了 YZT_BASEMAP_PROXY 时服务器底图也一样（ADR 0165）
  const modelProxy = env.YZT_3DT_PROXY;
  const basemapProxy = env.YZT_BASEMAP_PROXY;
  const localFiles = localFilesPlugin({
    ...(modelProxy ? {} : { '/3dt': localPath('3dt') }),
    // 缺的文件回 404，不回落到 index.html：读取器靠 404 认缺瓦片，和线上的 nginx 一样
    ...(basemapProxy ? {} : { '/basemap': { directory: localPath('basemap'), fallthrough: false } }),
    // 地形瓦片同样回 404：范围外 MapLibre 不请求，缺块就是没放好，不能当成首页（ADR 0183）
    '/terrain': { directory: localPath('terrain'), fallthrough: false },
    '/design.local': localPath('design')
  });

  // 本地开发服务器下发开发用的天地图配置，生产产物和 preview 始终用 dist/runtime-config.json（默认内网安全态，ADR 0198）
  const runtimeConfigDev = runtimeConfigDevPlugin(env.DEV_TIANDITU_KEY);

  return {
    plugins: [
      vueJsx(),
      ...generators,
      staticFiles,
      runtimeConfigDev,
      localFiles,
      thirdPartyNoticesPlugin(),
      buildOutputPlugin()
    ],
    resolve: {
      // 直接读取 tsconfig 的 paths，不再单独维护一份别名
      tsconfigPaths: true
    },
    build: {
      rolldownOptions: {
        output: {
          chunkFileNames: chunk => `assets/${chunkName(chunk)}-[hash].js`
        }
      }
    },
    server: {
      // 预览工具用 PORT 分配端口（.claude/launch.json 的 autoPort），被占用时直接失败；没有 PORT 时沿用 Vite 的默认端口
      ...(env.PORT ? { port: Number(env.PORT), strictPort: true } : {}),
      // vite preview 默认沿用这里的代理
      proxy: {
        [`${apiBaseUrl}/`]: {
          target: env.PROXY_TARGET,
          changeOrigin: true,
          rewrite: path => path.slice(apiBaseUrl.length)
        },
        // AI 对话的后端是另一个服务（docs/modules/ai-chat.md）
        [`${aiApiBaseUrl}/`]: {
          target: env.AI_PROXY_TARGET,
          changeOrigin: true,
          rewrite: path => path.slice(aiApiBaseUrl.length)
        },
        // 模型数据从那台服务器取，地址和部署后一样；清单也从它取
        ...(modelProxy ? { '/3dt/': { target: modelProxy, changeOrigin: true } } : {}),
        // 服务器底图从那台服务器取，Range 请求和 206 原样转发（ADR 0165）
        ...(basemapProxy ? { '/basemap/': { target: basemapProxy, changeOrigin: true } } : {})
      }
    },
    test: {
      // 把转换结果缓存到 node_modules/.vitest-cache，之后的运行跳过转换（见 docs/config/vite-config.md）
      fsModuleCache: true,
      // 每个用例结束后撤销 vi.stubEnv，避免影响其他用例
      unstubEnvs: true,
      // 部署时决定的开关，很多用例依赖它的默认行为：固定下来，改 .env 不影响测试（ADR 0132、0140）
      env: {
        VITE_RESOURCE_MIN_ZOOM_ENABLED: 'true',
        VITE_PREFERENCES_ENABLED: 'true',
        VITE_PREFERENCE_BASEMAP: 'true',
        VITE_PREFERENCE_BASEMAP_LABELS: 'true',
        VITE_PREFERENCE_BASEMAP_TERRAIN: 'true',
        VITE_PREFERENCE_BOUNDARIES: 'true',
        VITE_PREFERENCE_RESOURCE_LAYERS: 'true',
        VITE_PREFERENCE_RESOURCE_SYMBOLS: 'true',
        VITE_PREFERENCE_RESOURCE_PANEL: 'true',
        VITE_PREFERENCE_SCENE_MODELS: 'true',
        VITE_PREFERENCE_CURRENT_LAYERS: 'true',
        VITE_PREFERENCE_DATA_QUERY_PRESETS: 'true',
        VITE_LAYER_HINTS_ENABLED: 'true',
        VITE_LAYER_HINT_LOADING: 'true',
        VITE_LAYER_HINT_FAILED: 'true',
        VITE_LAYER_HINT_DONE: 'true',
        VITE_LAYER_HINT_CONFIG_ERROR: 'true',
        VITE_LAYER_HINT_MINZOOM: 'true',
        VITE_LAYER_HINT_COVERING: 'true',
        VITE_MAP_MOUSE_2D: 'maplibre',
        VITE_MAP_MOUSE_3D: 'cesium',
        VITE_LAYERS_PER_DIMENSION: 'false',
        VITE_REGION_CLIP_MODE: 'business-only',
        // 测试不读地形瓦片：地形数据只经 app 注入，页面和组件的测试不注入（ADR 0170、0183）
        VITE_SCENE_TERRAIN_URL: '/terrain/jiangsu-alos/tiles.json'
      },
      // 两个项目继承上面的插件、别名和 Sass 配置（ADR 0040）
      projects: [
        {
          extends: true,
          test: {
            name: 'unit',
            include: ['src/**/*.test.{ts,tsx}', 'tools/**/*.test.ts'],
            exclude: [...configDefaults.exclude, 'src/**/*.browser.test.{ts,tsx}'],
            environment: 'jsdom',
            setupFiles: ['src/test-setup.ts'],
            // 交给 Node 直接加载时，element-plus 会拿到 CommonJS 版的 async-validator，表单校验在测试中永远通过（见 docs/config/vite-config.md）
            server: { deps: { inline: ['element-plus'] } }
          }
        },
        {
          extends: true,
          // 跨测试文件才出现的应用依赖提前构建，避免干净环境运行中重载页面
          optimizeDeps: {
            include: [
              'axios',
              '@tanstack/vue-query',
              'core-js/es/disposable-stack',
              'core-js/es/symbol/dispose',
              'element-plus/es/locale/lang/zh-cn',
              'jwt-decode',
              'pinia',
              'vue-router'
            ]
          },
          test: {
            name: 'browser',
            // MapLibre 与驾驶舱共用软件 WebGL，逐文件执行避免渲染资源竞争
            fileParallelism: false,
            include: ['src/**/*.browser.test.{ts,tsx}'],
            setupFiles: ['src/test-setup.ts', 'src/test-setup.browser.ts'],
            browser: browserTestOptions
          }
        }
      ]
    }
  };
});
