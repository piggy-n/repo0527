import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import { Role } from '@/shared/auth/roles';
import { useSessionStore } from '@/shared/auth/session-store';
import { required } from '@/shared/testing/required';
import { routesWithoutPages } from '../../router/test-routes';
import { HeaderNav } from './HeaderNav';

// 用真实的路由表：导航的权限来自路由的 meta.roles
async function mountNav(role: Role, path: string) {
  const pinia = createPinia();
  setActivePinia(pinia);
  useSessionStore().start({ token: 't', user: { loginName: 'u', role } });
  const router = createRouter({ history: createMemoryHistory(), routes: routesWithoutPages() });
  await router.push(path);
  return mount(HeaderNav, { global: { plugins: [pinia, router] }, attachTo: document.body });
}

// 桌面导航中各项的文字，以及被标为当前页的那一项
function desktopNav(wrapper: Awaited<ReturnType<typeof mountNav>>) {
  const desktop = wrapper.find('[class*="_desktop_"]');
  return {
    labels: [...desktop.element.children].map(element => element.textContent?.trim()),
    active: desktop.find('[class*="_active_"]').text()
  };
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('HeaderNav', () => {
  it('管理员看到资源管理和系统管理，当前页被选中', async () => {
    const wrapper = await mountNav(Role.admin, '/current-map');

    expect(desktopNav(wrapper)).toEqual({
      labels: ['资源管理', '现状底图', '查询统计', '文件管理', '系统管理', 'AI+'],
      active: '现状底图'
    });
  });

  it('普通用户看到数据下载；在查询统计的子页面时选中查询统计', async () => {
    const wrapper = await mountNav(Role.user, '/data-query');

    expect(desktopNav(wrapper)).toEqual({
      labels: ['现状底图', '查询统计', '数据下载', '文件管理', 'AI+'],
      active: '查询统计'
    });
  });

  it('AI+ 在它的页面上选中，展开后只有一列页面、没有分组', async () => {
    const wrapper = await mountNav(Role.user, '/indicator-simulation');
    expect(desktopNav(wrapper).active).toBe('AI+');

    const agent = wrapper.findAll('button').find(button => button.text() === 'AI+');
    await agent?.trigger('click');
    await vi.waitFor(() => expect(document.querySelector('[class*="_single_"]')).not.toBeNull());

    const panel = document.querySelector('[class*="_single_"]');
    expect([...(panel?.querySelectorAll('a') ?? [])].map(link => [link.textContent, link.getAttribute('href')])).toEqual([
      ['AI对话', '/ai-chat'],
      ['智能体', '/indicator-simulation']
    ]);
    // 查询统计的面板也渲染在 body 下，只看 AI+ 所在的弹层
    expect(panel?.closest('.el-popper')?.querySelector('[class*="_groups_"]')).toBeNull();
  });

  it('专项统计里的两个驾驶舱是新标签页打开的链接', async () => {
    const wrapper = await mountNav(Role.user, '/current-map');

    const query = wrapper.findAll('button').find(button => button.text() === '查询统计');
    await query?.trigger('click');
    await vi.waitFor(() => expect(document.querySelector('[class*="_groups_"]')).not.toBeNull());
    const special = [...document.querySelectorAll<HTMLElement>('[class*="_groups_"] button')].find(
      button => button.textContent?.trim() === '专项统计'
    );
    special?.dispatchEvent(new MouseEvent('mouseenter'));
    await vi.waitFor(() => expect(document.querySelector('a[href="/city-dashboard"]')).not.toBeNull());

    const dashboards = [...document.querySelectorAll('a[target="_blank"]')];
    expect(dashboards.map(link => [link.textContent, link.getAttribute('href'), link.getAttribute('rel')])).toEqual([
      ['城市国土空间监测驾驶舱', '/city-dashboard', 'noopener'],
      ['城市国土空间监测综合分析驾驶舱', '/land-space-analysis', 'noopener']
    ]);
  });

  it('查询统计的小三角不由 Popper 按面板宽度重算，展开右列前后都没有行内位置；一层下拉照旧（用户 2026-12-16）', async () => {
    const wrapper = await mountNav(Role.user, '/current-map');

    const query = wrapper.findAll('button').find(button => button.text() === '查询统计');
    await query?.trigger('click');
    await vi.waitFor(() => expect(document.querySelector('[class*="_groups_"]')).not.toBeNull());
    const groups = required(document.querySelector('[class*="_groups_"]'), '左列');
    const popper = required(groups.closest<HTMLElement>('.el-popper'), '查询统计的弹层');
    const arrow = required(popper.querySelector<HTMLElement>('.el-popper__arrow'), '小三角');
    expect(popper.classList).toContain('popover-arrow-pinned');
    expect(popper.style.getPropertyValue('--popper-arrow-left')).toMatch(/px$/);
    expect(arrow.style.left).toBe('');

    const special = [...popper.querySelectorAll<HTMLElement>('[class*="_groups_"] button')].find(
      button => button.textContent?.trim() === '专项统计'
    );
    special?.dispatchEvent(new MouseEvent('mouseenter'));
    await vi.waitFor(() => expect(popper.querySelector('[class*="_links_"]')).not.toBeNull());
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(arrow.style.left).toBe('');

    const agent = wrapper.findAll('button').find(button => button.text() === 'AI+');
    await agent?.trigger('click');
    await vi.waitFor(() => expect(document.querySelector('[class*="_single_"]')).not.toBeNull());
    expect(document.querySelector('[class*="_single_"]')?.closest('.el-popper')?.classList).not.toContain(
      'popover-arrow-pinned'
    );
  });

  it('在数据查询页：数据查询是左列的链接且选中，专项统计不选中、不展开右列，点数据查询关上面板', async () => {
    const wrapper = await mountNav(Role.admin, '/data-query');

    const query = wrapper.findAll('button').find(button => button.text() === '查询统计');
    await query?.trigger('click');
    await vi.waitFor(() => expect(document.querySelector('[class*="_groups_"]')).not.toBeNull());
    const column = required(document.querySelector('[class*="_groups_"]'), '左列');
    expect([...column.children].map(child => [child.tagName, child.textContent?.trim()])).toEqual([
      ['A', '数据查询'],
      ['BUTTON', '专项统计']
    ]);
    const link = required(column.querySelector('a'), '数据查询的链接');
    expect(link.getAttribute('href')).toBe('/data-query');
    expect(column.querySelectorAll('[class*="_optionActive_"]')).toHaveLength(1);
    expect(link.className).toContain('_optionActive_');
    const panel = required(column.parentElement, '查询统计的面板');
    expect(panel.querySelector('[class*="_links_"]')).toBeNull();

    // 悬停专项统计时才展开右列
    const special = required(column.querySelector('button'), '专项统计');
    special.dispatchEvent(new MouseEvent('mouseenter'));
    await vi.waitFor(() => expect(panel.querySelector('[class*="_links_"]')?.textContent).toContain('城市国土空间监测基本统计'));

    // 点当前页面的链接路由不变，也要关上面板
    link.click();
    // 关上后面板卸载，或者留着但标为隐藏
    const shown = () => {
      const popper = panel.closest<HTMLElement>('.el-popper');
      return panel.isConnected && popper?.getAttribute('aria-hidden') !== 'true' && popper?.style.display !== 'none';
    };
    await vi.waitFor(() => expect(shown()).toBe(false));
  });

  it('链接项渲染为指向对应页面的链接', async () => {
    const wrapper = await mountNav(Role.user, '/current-map');

    expect(wrapper.find('a[href="/file-management"]').exists()).toBe(true);
  });
});
