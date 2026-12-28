import { Loading } from '@element-plus/icons-vue';
import { ElIcon } from 'element-plus';
import { defineComponent, type PropType } from 'vue';
import type { FeatureRow } from './fields';
import styles from './FeatureDetailRows.module.scss';

/**
 * 要素详情两列字段列表（现状底图与数据查询共用）：
 * 左列字段名（长名称自动换行完整展示，缺名回退字段编码），右列取值（空值显示 "-"，支持附注与加载态）
 */
export const FeatureDetailRows = defineComponent({
  name: 'FeatureDetailRows',
  props: {
    rows: { type: Array as PropType<readonly FeatureRow[]>, required: true },
    /** pending 行是否显示加载转圈（由外层 useDelayedFlag 控制延迟） */
    spinning: { type: Boolean, default: false }
  },
  setup(props) {
    return () => (
      <dl class={styles.rows}>
        {props.rows.map(({ key, label, value, secondary, pending }) => (
          <div key={key} class={styles.row}>
            <dt title={label ?? key}>{label ?? <span class={styles.code}>{key}</span>}</dt>
            {pending ? (
              <dd data-pending>
                {props.spinning && (
                  <ElIcon class={['is-loading', styles.pending]} aria-label="正在加载">
                    <Loading />
                  </ElIcon>
                )}
              </dd>
            ) : (
              <dd
                class={[value === null && styles.dim, secondary !== undefined && styles.measured]}
                data-empty={value === null || undefined}
              >
                {value ?? '-'}
                {secondary !== undefined && <span class={styles.secondary}>{secondary}</span>}
              </dd>
            )}
          </div>
        ))}
      </dl>
    );
  }
});
