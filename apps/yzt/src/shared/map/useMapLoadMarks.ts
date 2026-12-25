import type { MapContext } from '@mx/map-vue';
import { onScopeDispose, watch } from 'vue';
import type { LoadTrace } from '../perf/load-trace';
import { type LoginToMapStep, loginToMap } from '../perf/login-to-map';

export interface MapLoadMarksOptions {
  /** 暂缓记录 settled 的条件（如首屏边界优先闸门）：为 true 时等到放行并提交样式后再等画面稳定 */
  readonly holdSettled?: () => boolean;
}

// 等到闸门放行（flush: 'post' 保证样式绑定器已在本轮提交业务图层）；中止时立即停止侦听
function waitUntilReleased(holding: () => boolean, signal: AbortSignal): Promise<void> {
  if (!holding()) {
    return Promise.resolve();
  }
  if (signal.aborted) {
    return Promise.reject(new DOMException('已中止', 'AbortError'));
  }
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      stop();
      signal.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(new DOMException('已中止', 'AbortError'));
    };
    const stop = watch(
      holding,
      value => {
        if (!value) {
          cleanup();
          resolve();
        }
      },
      { flush: 'post' }
    );
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * 登录后第一次进入地图时，记下地图页开始创建、视图就绪和第一次画面稳定（docs/modules/perf.md）。
 * 在 provideMap 所在组件的 setup 里调用；不在一轮里（例如刷新了地图页）时什么也不做
 */
export function useMapLoadMarks(
  map: Pick<MapContext, 'whenReady' | 'whenSettled'> & Partial<Pick<MapContext, 'whenComplete'>>,
  trace: LoadTrace<LoginToMapStep> = loginToMap,
  options?: MapLoadMarksOptions
): void {
  if (!trace.recording) {
    return;
  }
  trace.mark('page');
  const controller = new AbortController();
  onScopeDispose(() => controller.abort());
  const { signal } = controller;
  // 视图失败、页面卸载时等待以错误结束，这一轮就停在已经记下的步骤
  void (async () => {
    await map.whenReady(signal);
    if (signal.aborted) {
      return;
    }
    trace.mark('view-ready');
    if (options?.holdSettled?.()) {
      await waitUntilReleased(options.holdSettled, signal);
      if (signal.aborted) {
        return;
      }
      // 放行后若没有新增业务图层，whenComplete 会主动重画一帧确认空闲，避免挂起
      await (map.whenComplete ? map.whenComplete(signal) : map.whenSettled(signal));
    } else {
      await map.whenSettled(signal);
    }
    if (signal.aborted) {
      return;
    }
    trace.mark('settled');
  })().catch(() => undefined);
}
