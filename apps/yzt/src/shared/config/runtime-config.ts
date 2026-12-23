import { z } from 'zod';
import { http } from '../http/client';

/** 天地图浏览器端 key 的格式：32 位十六进制（ADR 0031） */
export const TIANDITU_KEY_PATTERN = /^[0-9a-f]{32}$/i;

/** 天地图的配置；内网部署（不请求公网）时为 null */
export interface TiandituConfig {
  /** 浏览器端 key，会写在每个瓦片地址里 */
  readonly key: string;
}

/** 发布目录的运行时配置（ADR 0198）：产物默认按内网安全态发布，公网服务器由 nginx 覆写 /runtime-config.json */
export interface RuntimeConfig {
  readonly tianditu: TiandituConfig | null;
}

/** 默认配置（内网安全态）：不向天地图发任何请求 */
export const DEFAULT_RUNTIME_CONFIG: RuntimeConfig = Object.freeze({ tianditu: null });

const tiandituConfigSchema = z.strictObject({
  key: z.string().regex(TIANDITU_KEY_PATTERN, '不是有效的天地图 key（应为 32 位十六进制）')
});

export const runtimeConfigSchema = z.strictObject({
  tianditu: tiandituConfigSchema.nullable()
});

/**
 * 读取部署的运行时配置（ADR 0198）：不经过 /backend、带时间戳绕过缓存；
 * 读不到、返回网页或格式不合法时打印一条警告并回退到内网安全态（不请求天地图），请求被取消时照样抛出
 */
export async function fetchRuntimeConfig(signal?: AbortSignal): Promise<RuntimeConfig> {
  const url = new URL(`${import.meta.env.BASE_URL}runtime-config.json`, window.location.href);
  url.searchParams.set('t', String(Date.now()));
  try {
    return await http.get(url.href, { schema: runtimeConfigSchema, envelope: false, signal, silent: true });
  } catch (error) {
    if (signal?.aborted) {
      throw error;
    }
    console.warn('[runtime-config] 读不到部署的运行时配置，这次按内网默认（不请求天地图）', error);
    return DEFAULT_RUNTIME_CONFIG;
  }
}
