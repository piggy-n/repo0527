import type { AxiosAdapter } from 'axios';
import type { ApiError } from './errors';

/** 出错的请求发出时的信息 */
export interface SentRequest {
  /** 发出时 getHeaders 返回的请求头 */
  headers: Record<string, string>;
}

/** 演示用的 Mock（只在演示分支，docs/demo/industry-space.md）：由 app 在开关打开时注入 */
export interface HttpMock {
  /** 接口请求都交给它，由它决定自己回答还是交给默认的适配器 */
  readonly adapter: AxiosAdapter;
  /** 地图发往后端的地址先问它：返回新地址时改用新地址、不带 token，返回 null 时照常 */
  readonly mapUrl: (url: string) => string | null;
}

/** 由 app 在启动时注入的回调，shared/http 因此不依赖路由、UI 和鉴权 */
export interface HttpHooks {
  /** 每个请求附加的请求头，例如登录 token */
  getHeaders?: () => Record<string, string>;
  /** 发请求前判断登录凭据（如 token）是否已过期；返回 true 时不发出请求，按未登录处理：抛出 unauthorized，并触发 onUnauthorized */
  isCredentialExpired?: () => boolean;
  /** 未登录或登录过期；不受 silent 影响，也不再触发 onError。请求往返期间会话可能已经更换，用 request 判断是否是旧会话的请求 */
  onUnauthorized?: (error: ApiError, request: SentRequest) => void;
  /** 需要提示用户的错误；取消的请求和 silent 请求不会触发 */
  onError?: (error: ApiError) => void;
  /** 演示用的 Mock；没有时请求照常发出，登录过期的判断在它之前 */
  mock?: HttpMock;
}

let hooks: HttpHooks = {};

/** 替换全部回调；测试结束时传入空对象复原 */
export function configureHttp(next: HttpHooks): void {
  hooks = next;
}

export function getHttpHooks(): HttpHooks {
  return hooks;
}
