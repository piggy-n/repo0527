import { ElMessage } from 'element-plus';
import { defineComponent, type PropType } from 'vue';
import { TreeAction } from '@/shared/tree-row/TreeRow';
import type { ResultExport } from '../composables/useResultExport';
import type { IndicatorLeaf } from '../indicator-tree';

/**
 * 导出指标的成果数据包（左侧指标后面、右侧成果的标题栏）：图标按钮，点击不冒泡；
 * 导出中转圈、不能再点，没有成果记录时置灰（两处都不渲染这种指标）；失败时提示是哪个指标和原因
 */
export const ResultExportAction = defineComponent({
  name: 'ResultExportAction',
  props: {
    exporter: { type: Object as PropType<ResultExport>, required: true },
    indicator: { type: Object as PropType<IndicatorLeaf>, required: true }
  },
  setup(props) {
    async function run() {
      const { dataId, name } = props.indicator;
      if (dataId === null) {
        return;
      }
      const result = await props.exporter.start({ id: dataId, name });
      // 带上指标名称：可能已经换了指标，或几个指标同时在导出
      if (result?.kind === 'error') {
        ElMessage.error(`「${name}」导出失败：${result.message}`);
      }
    }

    return () => {
      const { dataId, name } = props.indicator;
      return (
        <TreeAction
          icon="dashboard-download"
          label="导出成果数据包"
          ariaLabel={`导出${name}的成果数据包`}
          busy={dataId !== null && props.exporter.isDownloading(dataId)}
          disabled={dataId === null}
          onClick={() => void run()}
        />
      );
    };
  }
});
