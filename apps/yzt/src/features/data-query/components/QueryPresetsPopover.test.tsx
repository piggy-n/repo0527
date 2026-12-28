import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { effectScope } from 'vue';
import { required } from '@/shared/testing/required';
import { EMPTY_CONDITIONS } from '../conditions';
import { useQueryPresets } from '../composables/useQueryPresets';
import type { QueryPresetPayload } from '../query-presets';
import { QueryPresetsPopover } from './QueryPresetsPopover';
import { SavePresetPopover } from './SavePresetPopover';

const REGION_PAYLOAD: QueryPresetPayload = {
  objects: [
    {
      code: 'bgdc_dltb',
      year: 2025,
      name: '地类图斑',
      checked: true,
      conditions: {
        added: ['DLBM'],
        values: { DLBM: { control: 'SELECT', values: ['0101'] } },
        match: 'AND'
      },
      conditionCount: 1
    }
  ],
  currentKey: 'bgdc_dltb_2025',
  scope: { kind: 'region', code: '320100', label: '江苏省 / 南京市' }
};

const PROVINCE_PAYLOAD: QueryPresetPayload = {
  objects: [
    {
      code: 'bgdc_gdzl',
      year: 2025,
      name: '耕地资源',
      checked: true,
      conditions: EMPTY_CONDITIONS,
      conditionCount: 0
    }
  ],
  currentKey: 'bgdc_gdzl_2025',
  scope: { kind: 'province' }
};

afterEach(() => {
  document.body.innerHTML = '';
});

describe('SavePresetPopover', () => {
  it('预填默认方案名并支持保存，本地 SHP 范围时显示短提示', async () => {
    const saved: string[] = [];
    const wrapper = mount(SavePresetPopover, {
      props: {
        snapshot: REGION_PAYLOAD,
        isShp: true,
        onSave: (name: string) => saved.push(name)
      },
      attachTo: document.body
    });

    const input = wrapper.get('input[data-save-preset-input]');
    expect((input.element as HTMLInputElement).value).toBe('地类图斑 2025 · 南京市');
    expect(wrapper.get('[data-save-preset-shp-note]').text()).toBe('SHP 文件不随方案保存');

    await input.setValue('自定义水田方案');
    await wrapper.get('[data-save-preset-submit]').trigger('click');
    expect(saved).toStrictEqual(['自定义水田方案']);
  });

  it('未手动编辑前默认方案名随 snapshot 实时同步，手动编辑后不再被覆盖', async () => {
    const wrapper = mount(SavePresetPopover, {
      props: { snapshot: REGION_PAYLOAD },
      attachTo: document.body
    });
    const input = wrapper.get<HTMLInputElement>('input[data-save-preset-input]');
    expect(input.element.value).toBe('地类图斑 2025 · 南京市');

    await wrapper.setProps({ snapshot: PROVINCE_PAYLOAD });
    expect(input.element.value).toBe('耕地资源 2025 · 江苏省');

    await input.setValue('手工命名');
    await wrapper.setProps({ snapshot: REGION_PAYLOAD });
    expect(input.element.value).toBe('手工命名');
  });
});

describe('QueryPresetsPopover', () => {
  it('常用方案标题最左侧区分置顶图标与 1/2 序号，支持搜索、置顶、重命名、清空与回填', async () => {
    const now = new Date(2026, 11, 27, 15, 0, 0).getTime();
    const scope = effectScope();
    const presets = required(
      scope.run(() => useQueryPresets({ now: () => now })),
      '方案拥有者'
    );
    const p1 = required(presets.save('南京水田核查', REGION_PAYLOAD), 'p1');
    const p2 = required(presets.save('全省耕地摸底', PROVINCE_PAYLOAD), 'p2');
    presets.togglePin(p1.id);

    const applied: QueryPresetPayload[] = [];
    const wrapper = mount(QueryPresetsPopover, {
      props: {
        presets,
        onApply: (item: QueryPresetPayload) => applied.push(item)
      },
      attachTo: document.body
    });

    const cards = wrapper.findAll('[data-preset-card]');
    expect(cards).toHaveLength(2);
    // 置顶项最左侧为置顶图标，非置顶项最左侧为序号 1
    expect(cards[0]?.find('[data-preset-pinned]').exists()).toBe(true);
    expect(cards[1]?.find('[data-preset-seq]').text()).toBe('1');
    // 常用方案不显示时间戳与对象彩色圆点
    expect(cards[0]?.find('[data-history-time]').exists()).toBe(false);

    // 搜索关键词按名称/区域实时过滤
    const searchInput = wrapper.get('input[data-presets-search]');
    await searchInput.setValue('全省');
    expect(wrapper.findAll('[data-preset-card]')).toHaveLength(1);
    expect(wrapper.get('[data-preset-card]').text()).toContain('全省耕地摸底');
    await searchInput.setValue('');
    expect(wrapper.findAll('[data-preset-card]')).toHaveLength(2);

    // 内联重命名
    const renameBtn = cards[1]?.get('[data-preset-action="rename"]');
    await renameBtn?.trigger('click');
    const renameInput = wrapper.get('input[data-preset-rename-input]');
    await renameInput.setValue('全省优等耕地');
    await wrapper.get('[data-preset-rename-save]').trigger('click');
    expect(presets.saved.value.find(item => item.id === p2.id)?.name).toBe('全省优等耕地');

    // 在卡片内部子按钮（置顶/重命名/删除）上按 Enter/Space 不会冒泡触发回填卡片
    const pinBtn = wrapper.get(`[data-preset-card="${p1.id}"] [data-preset-action="pin"]`);
    await pinBtn.trigger('keydown', { key: 'Enter' });
    await pinBtn.trigger('keydown', { key: ' ' });
    expect(applied).toHaveLength(0);

    // 在卡片本体上按 Enter 仍正常触发回填
    await wrapper.get(`[data-preset-card="${p1.id}"]`).trigger('keydown', { key: 'Enter' });
    expect(applied).toHaveLength(1);

    // 点击卡片触发回填
    await wrapper.get(`[data-preset-card="${p1.id}"]`).trigger('click');
    expect(applied).toHaveLength(2);
    expect(applied[1]?.scope).toStrictEqual(REGION_PAYLOAD.scope);

    // 点击清空图标展开内联确认并清空常用方案
    await wrapper.get('[data-presets-clear]').trigger('click');
    expect(wrapper.find('[data-presets-clear-confirm]').exists()).toBe(true);
    await wrapper.get('[data-presets-clear-ok]').trigger('click');
    expect(presets.saved.value).toHaveLength(0);
    expect(wrapper.get('[data-presets-empty]').text()).toBe('暂无常用方案');
    scope.stop();
  });

  it('历史查询以时间为头部去重展示，支持收藏为常用方案与清空历史', async () => {
    let clock = new Date(2026, 11, 27, 15, 0, 0).getTime();
    const scope = effectScope();
    const presets = required(
      scope.run(() => useQueryPresets({ now: () => clock })),
      '方案拥有者'
    );
    presets.recordHistory(REGION_PAYLOAD);
    clock -= 10 * 24 * 60 * 60 * 1000;
    presets.recordHistory(PROVINCE_PAYLOAD);

    const promoted: string[] = [];
    const wrapper = mount(QueryPresetsPopover, {
      props: {
        presets,
        onPromote: (id: string) => {
          promoted.push(id);
          presets.promoteHistory(id);
        }
      },
      attachTo: document.body
    });

    await wrapper.get('[data-presets-tab="history"]').trigger('click');
    const historyCards = wrapper.findAll('[data-history-card]');
    expect(historyCards).toHaveLength(2);
    expect(historyCards[0]?.find('[data-history-time]').exists()).toBe(true);
    expect(wrapper.find('[data-presets-time-filter]').exists()).toBe(true);

    // 收藏第一条历史记录自动切到常用方案页签
    await historyCards[0]?.get('[data-preset-action="promote"]').trigger('click');
    expect(promoted).toHaveLength(1);
    expect(presets.saved.value).toHaveLength(1);
    expect(wrapper.get('[data-presets-tab="saved"]').attributes('aria-selected')).toBe('true');

    // 切回历史查询并清空
    await wrapper.get('[data-presets-tab="history"]').trigger('click');
    await wrapper.get('[data-presets-clear]').trigger('click');
    await wrapper.get('[data-presets-clear-ok]').trigger('click');
    expect(presets.history.value).toHaveLength(0);
    expect(wrapper.get('[data-presets-empty]').text()).toBe('暂无历史查询');
    scope.stop();
  });
});
