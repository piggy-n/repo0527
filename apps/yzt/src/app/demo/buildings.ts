import { decodeBuildings, type DemoBuildings } from './building-data';
import buildingsUrl from './buildings.json?url';

// 演示的单体建筑数据：Mock 的接口和瓦片共用一份，第一次用到时下载、校验（约 1.27 MB，gzip 约 0.49 MB；开关关着时不下载）

let loading: Promise<DemoBuildings> | undefined;

async function download(): Promise<DemoBuildings> {
  const response = await fetch(buildingsUrl);
  if (!response.ok) {
    throw new Error(`演示的单体建筑数据读不到：${response.status}`);
  }
  return decodeBuildings(await response.json());
}

/** 整个页面下载一次；失败时下次重新下载 */
export function loadDemoBuildings(): Promise<DemoBuildings> {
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
