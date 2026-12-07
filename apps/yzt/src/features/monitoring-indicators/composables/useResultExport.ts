import { useRowDownloads } from '@/shared/file-transfer/useRowDownloads';
import type { IndicatorApi, ResultExportTarget } from '../api';

/**
 * 指标成果数据包的导出：按记录 ID 防重复，读完交给浏览器保存；页面销毁、换会话时中止。
 * 不渲染、不提示，左侧列表和右侧成果共用一份，同一个指标在两处的导出中状态一致。
 * 界面只转圈、不显示百分比，所以不接进度：每次进度都会让整棵指标树重新渲染
 */
export function useResultExport(api: IndicatorApi) {
  return useRowDownloads<ResultExportTarget>(target => target.id, (target, signal) => api.exportResult(target, signal));
}

export type ResultExport = ReturnType<typeof useResultExport>;
