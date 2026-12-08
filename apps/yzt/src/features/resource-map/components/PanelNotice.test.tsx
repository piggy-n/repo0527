import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { errorMessage, PanelNotice, PanelState } from './PanelNotice';

describe('PanelNotice', () => {
  it('出错的提示条读屏马上报出，带操作时点了发出 action；说明、警告的没有 role', async () => {
    const error = mount(PanelNotice, { props: { tone: 'error', text: '加载失败：超时', action: '重试' } });
    expect(error.attributes('data-notice')).toBe('error');
    expect(error.attributes('role')).toBe('alert');
    expect(error.text()).toBe('加载失败：超时重试');
    await error.get('button').trigger('click');
    expect(error.emitted('action')).toHaveLength(1);

    for (const tone of ['info', 'warning'] as const) {
      const notice = mount(PanelNotice, { props: { tone, text: '说明' } });
      expect(notice.attributes('data-notice')).toBe(tone);
      expect(notice.attributes('role')).toBeUndefined();
      expect(notice.find('button').exists()).toBe(false);
    }
  });

  it('出错的原因：Error 取 message，别的写"未知错误"', () => {
    expect(errorMessage(new Error('系统异常'))).toBe('系统异常');
    expect(errorMessage('系统异常')).toBe('未知错误');
  });
});

describe('PanelState', () => {
  it('居中的状态：loading 时文字上面转圈，有提示时下面再一行', () => {
    const loading = mount(PanelState, { props: { text: '正在搜索…', loading: true } });
    expect(loading.find('.is-loading').exists()).toBe(true);
    expect(loading.text()).toBe('正在搜索…');

    const empty = mount(PanelState, { props: { text: '这里没有可查询的要素', hint: '放大地图后再点' } });
    expect(empty.find('.is-loading').exists()).toBe(false);
    expect(empty.findAll('span').map(span => span.text())).toStrictEqual(['这里没有可查询的要素', '放大地图后再点']);
  });
});
