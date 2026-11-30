import { MxTitle } from '@mx/ui';
import { ElButton, ElDialog } from 'element-plus';
import { defineComponent, type PropType, type Ref } from 'vue';
import styles from './ResourceManagement.module.scss';

/** 等待回答的拥有者：useDiscardConfirm 给出的两项 */
interface DiscardOwner {
  confirming: Readonly<Ref<boolean>>;
  answerDiscard: (discard: boolean) => void;
}

/** 离开编辑前的确认（useDiscardConfirm 的 allowLeave）；渲染在组件里，随页面卸载关闭，标题栏和其他弹窗一致 */
export const DiscardChangesDialog = defineComponent({
  name: 'DiscardChangesDialog',
  props: {
    owner: { type: Object as PropType<DiscardOwner>, required: true },
    // 说明这次放弃的是哪些修改
    message: { type: String, required: true }
  },
  setup(props) {
    return () => (
      <ElDialog
        class={['dialog-panel-header', styles.confirmDialog]}
        modelValue={props.owner.confirming.value}
        title="放弃未保存的修改？"
        appendToBody
        destroyOnClose
        closeOnClickModal={false}
        // 点右上角关闭、按 Esc 都算"继续编辑"
        onUpdate:modelValue={(open: boolean) => {
          if (!open) {
            props.owner.answerDiscard(false);
          }
        }}
      >
        {{
          header: () => <MxTitle level="panel">放弃未保存的修改？</MxTitle>,
          default: () => <p class={styles.confirmMessage}>{props.message}</p>,
          footer: () => (
            <>
              <ElButton onClick={() => props.owner.answerDiscard(false)}>继续编辑</ElButton>
              <ElButton type="danger" onClick={() => props.owner.answerDiscard(true)}>
                放弃修改
              </ElButton>
            </>
          )
        }}
      </ElDialog>
    );
  }
});
