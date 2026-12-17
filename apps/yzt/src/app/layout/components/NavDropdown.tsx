import { ArrowRight } from '@element-plus/icons-vue';
import { ElIcon, ElPopover, type PopoverInstance } from 'element-plus';
import { computed, defineComponent, type PropType, ref, watch } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import { useElementSize } from '@vueuse/core';
import { SvgIcon } from '@/shared/icons/SvgIcon';
import { isNavItemActive, type NavDropdown as NavDropdownItem, type NavLinkTarget, type NavMenu } from '../menus';
import styles from './HeaderNav.module.scss';

// 两级下拉的小三角不由 Popper 按面板宽度重算（popover-arrow-pinned，用户 2026-12-16）
const ARROW_PINNED = { modifiers: [{ name: 'arrow', enabled: false }] };

/** 下拉的导航项：两级下拉左列是分组（只有一页的组直接是链接），悬停或聚焦分组时右列显示该组的页面；一层下拉只有一列页面 */
export const NavDropdown = defineComponent({
  name: 'NavDropdown',
  props: {
    item: { type: Object as PropType<NavDropdownItem | NavMenu>, required: true }
  },
  setup(props) {
    const route = useRoute();
    const router = useRouter();
    const popoverRef = ref<PopoverInstance>();
    const buttonRef = ref<HTMLButtonElement>();
    const { width: buttonWidth } = useElementSize(buttonRef, undefined, { box: 'border-box' });
    const groups = computed(() => (props.item.kind === 'dropdown' ? props.item.groups : []));

    // 默认显示当前页面所在的分组；当前页面不在有下一级的组里（如直接是链接的数据查询）时不选分组、不显示右列
    const initialGroup = () =>
      groups.value.findIndex(group => !group.direct && group.links.some(link => link.route === route.name));
    const activeGroup = ref(initialGroup());
    const links = computed(() =>
      props.item.kind === 'menu' ? props.item.links : (groups.value[activeGroup.value]?.links ?? [])
    );
    const selectGroup = (index: number) => {
      activeGroup.value = index;
    };
    // 点了链接就关上面板：点的是当前页面时路由不变，不会经过下面的 watch
    const close = () => popoverRef.value?.hide();

    // 跳转后关闭面板，下次打开时回到当前页面所在的分组
    watch(
      () => route.name,
      () => {
        popoverRef.value?.hide();
        activeGroup.value = initialGroup();
      }
    );

    // 新标签页打开的页面（驾驶舱）用普通链接交给浏览器，当前页面不变，点完关上面板
    const renderLink = (link: NavLinkTarget) =>
      link.newTab ? (
        <a
          key={link.route}
          href={router.resolve({ name: link.route }).href}
          target="_blank"
          rel="noopener"
          class={styles.option}
          onClick={close}
        >
          {link.label}
        </a>
      ) : (
        <RouterLink
          key={link.route}
          to={{ name: link.route }}
          class={[styles.option, link.route === route.name && styles.optionActive]}
          onClick={close}
          onMouseenter={() => {
            // 左列直接是链接的组：悬停时收起右列
            if (groups.value.some(group => group.direct && group.links[0]?.route === link.route)) {
              selectGroup(-1);
            }
          }}
        >
          {link.label}
        </RouterLink>
      );

    const renderLinks = () => (
      <div class={[styles.links, props.item.kind === 'menu' && styles.single]}>{links.value.map(renderLink)}</div>
    );

    // 两级下拉的面板左对齐导航项、右列只向右展开：右列出现、收起时左列不动，鼠标不落空（用户 2026-12-16）；
    // 小三角固定在导航项宽度的一半，即导航项的中心：Popper 按宽度重算时会因小数舍入偏 1 像素
    return () => {
      const twoLevel = props.item.kind === 'dropdown';
      return (
        <ElPopover
          ref={popoverRef}
          trigger="click"
          placement={twoLevel ? 'bottom-start' : 'bottom'}
          width="auto"
          popperClass={twoLevel ? 'popover-arrow-pinned' : undefined}
          popperStyle={twoLevel ? { '--popper-arrow-left': `${buttonWidth.value / 2}px` } : undefined}
          popperOptions={twoLevel ? ARROW_PINNED : undefined}
        >
          {{
            reference: () => (
              <button
                ref={buttonRef}
                type="button"
                class={[styles.item, isNavItemActive(props.item, route.name) && styles.active]}
              >
                <SvgIcon class={styles.icon} name={props.item.icon} size={20} />
                {props.item.label}
                <SvgIcon name="nav-arrow-color" size={16} />
              </button>
            ),
            default: () =>
              props.item.kind === 'menu' ? (
                renderLinks()
              ) : (
                <div class={styles.panel}>
                  <div class={styles.groups}>
                    {groups.value.map((group, index) => {
                      const [direct] = group.links;
                      if (group.direct && direct) {
                        return renderLink(direct);
                      }
                      return (
                        <button
                          key={group.label}
                          type="button"
                          class={[styles.option, index === activeGroup.value && styles.optionActive]}
                          onMouseenter={() => selectGroup(index)}
                          onFocus={() => selectGroup(index)}
                        >
                          {group.label}
                          <ElIcon>
                            <ArrowRight />
                          </ElIcon>
                        </button>
                      );
                    })}
                  </div>
                  {links.value.length > 0 && renderLinks()}
                </div>
              )
          }}
        </ElPopover>
      );
    };
  }
});
