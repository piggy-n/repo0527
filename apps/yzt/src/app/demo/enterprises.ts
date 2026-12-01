import { decodeEnterprises, type DemoEnterprise } from './enterprise-data';
import enterprisesUrl from './enterprises.json?url';

// 演示的企业点数据：Mock 的接口和瓦片共用一份，第一次用到时下载、校验（约 520 KB，开关关着时不下载）

let loading: Promise<readonly DemoEnterprise[]> | undefined;

async function download(): Promise<readonly DemoEnterprise[]> {
  const response = await fetch(enterprisesUrl);
  if (!response.ok) {
    throw new Error(`演示的企业点数据读不到：${response.status}`);
  }
  // 成立年数按打开页面的这一天算
  return decodeEnterprises(await response.json(), new Date());
}

/** 整个页面下载一次；失败时下次重新下载 */
export function loadDemoEnterprises(): Promise<readonly DemoEnterprise[]> {
  if (!loading) {
    const started = download();
    loading = started;
    started.catch(() => {
      if (loading === started) {
        loading = undefined;
      }
    });
  }
  return loading;
}
