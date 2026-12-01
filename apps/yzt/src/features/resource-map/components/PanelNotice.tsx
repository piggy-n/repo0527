import { Loading } from '@element-plus/icons-vue';
import { ElIcon } from 'element-plus';
import { defineComponent, type PropType } from 'vue';
import { type IconName, SvgIcon } from '@/shared/icons/SvgIcon';
import styles from './PanelNotice.module.scss';

/** 提示条的语气：说明、警告、出错 */
export type NoticeTone = 'info' | 'warning' | 'error';

const NOTICE_ICONS: Readonly<Record<NoticeTone, IconName>> = { info: 'info', warning: 'warning', error: 'warning' };

/** 出错的原因，写在提示条里 */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '未知错误';
}

/**
 * 点选、搜索的面板里的提示条：图标和文字，可以带一个文字操作（如重试），点了发出 action；
 * 出错的读屏马上报出（role="alert"），根元素的 data-notice 是语气
 */
export const PanelNotice = defineComponent({
  name: 'PanelNotice',
  props: {
    tone: { type: String as PropType<NoticeTone>, required: true },
    text: { type: String, required: true },
    /** 操作的名称；不传时没有操作 */
    action: { type: String, default: undefined }
  },
  emits: { action: () => true },
  setup(props, { emit }) {
    return () => (
      <div
        class={[styles.notice, styles[props.tone]]}
        role={props.tone === 'error' ? 'alert' : undefined}
        data-notice={props.tone}
      >
        <SvgIcon class={styles.noticeIcon} name={NOTICE_ICONS[props.tone]} size={14} />
        <span class={styles.noticeText}>{props.text}</span>
        {props.action !== undefined && (
          <button type="button" class={styles.link} onClick={() => emit('action')}>
            {props.action}
          </button>
        )}
      </div>
    );
  }
});

/** 点选、搜索的面板里居中的状态：识别中、加载中、没有结果，下面可以再一行灰色的提示 */
export const PanelState = defineComponent({
  name: 'PanelState',
  props: {
    text: { type: String, required: true },
    /** 文字上面转圈 */
    loading: { type: Boolean, default: false },
    hint: { type: String, default: undefined }
  },
  setup(props) {
    return () => (
      <div class={styles.state}>
        {props.loading && (
          <ElIcon class={['is-loading', styles.spinner]}>
            <Loading />
          </ElIcon>
        )}
        <span>{props.text}</span>
        {props.hint !== undefined && <span class={styles.hint}>{props.hint}</span>}
      </div>
    );
  }
});
