import { LatestController } from '@mx/utils';
import { getCurrentScope, onScopeDispose, readonly, type Ref, ref } from 'vue';
import { matchNaturalRule, NATURAL_EXAMPLES, type NaturalRule } from '../natural-language';

/** 模拟"AI 解析"的等待，同旧页面 */
export const PARSE_DELAY = 2000;

/** 一次解析的结果：被作废（下一次解析、cancel、作用域销毁）或者解析完；没有匹配的规则时 rule 为 null */
export type ParseResult =
  | { readonly kind: 'canceled' }
  | { readonly kind: 'parsed'; readonly rule: NaturalRule | null };

/** 智能问数的输入和模拟解析 */
export interface NaturalLanguage {
  readonly text: Readonly<Ref<string>>;
  readonly parsing: Readonly<Ref<boolean>>;
  readonly setText: (text: string) => void;
  /** "换一组"：依次换成下一条示例 */
  readonly nextExample: () => void;
  /** 等待后按规则匹配；作废表示成结果，不抛错 */
  readonly parse: () => Promise<ParseResult>;
  readonly cancel: () => void;
}

// 可中止的等待：中止时提前结束，由调用方检查信号
function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true }
    );
  });
}

export function useNaturalLanguage(): NaturalLanguage {
  if (!getCurrentScope()) {
    throw new Error('useNaturalLanguage 只能在组件的 setup 或 effectScope 中调用');
  }
  const text = ref(NATURAL_EXAMPLES[0] ?? '');
  let next = 1;
  const parsing = ref(false);
  const parses = new LatestController();
  onScopeDispose(() => parses[Symbol.dispose]());

  return {
    text: readonly(text),
    parsing: readonly(parsing),
    setText: value => {
      text.value = value;
    },
    nextExample: () => {
      text.value = NATURAL_EXAMPLES[next % NATURAL_EXAMPLES.length] ?? '';
      next = (next + 1) % NATURAL_EXAMPLES.length;
    },
    parse: async () => {
      const signal = parses.next();
      parsing.value = true;
      await wait(PARSE_DELAY, signal);
      // 被作废时状态归作废它的一方（下一次解析或 cancel）
      if (signal.aborted) {
        return { kind: 'canceled' };
      }
      parsing.value = false;
      return { kind: 'parsed', rule: matchNaturalRule(text.value) ?? null };
    },
    cancel: () => {
      parses.abort();
      parsing.value = false;
    }
  };
}
