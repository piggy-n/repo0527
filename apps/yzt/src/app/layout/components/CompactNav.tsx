import { Menu } from '@element-plus/icons-vue';
import { ElDropdown, ElDropdownItem, ElDropdownMenu, ElIcon } from 'element-plus';
import { defineComponent, type PropType } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { type IconName, SvgIcon } from '@/shared/icons/SvgIcon';
import { navigate } from '@/shared/router/navigate';
import { isNavItemActive, type NavDropdown, type NavItem, type NavLinkTarget, type NavMenu } from '../menus';
import styles from './HeaderNav.module.scss';

const divider = (key: string) => <li key={key} role="separator" class={styles.compactDivider} />;

/** 窄屏导航：全部页面收进一个下拉菜单；一级项带图标，下拉项（如"查询统计""AI+"）自成一块，前后加分隔线，子页面缩进 */
export const CompactNav = defineComponent({
  name: 'CompactNav',
  props: {
    items: { type: Array as PropType<NavItem[]>, required: true }
  },
  setup(props) {
    const router = useRouter();
    const route = useRoute();

    // 一级项传入图标和是否选中（同页的其他路由也算）；子页面不带图标，靠缩进表示层级
    // 新标签页打开的页面（驾驶舱）用 window.open，当前页面不变
    const open = ({ route: target, newTab }: NavLinkTarget) => {
      if (newTab) {
        window.open(router.resolve({ name: target }).href, '_blank', 'noopener');
        return;
      }
      void navigate(router, { name: target });
    };

    const link = (target: NavLinkTarget, icon?: IconName, active = target.route === route.name) => (
      <ElDropdownItem
        key={target.route}
        class={[!icon && styles.compactNested, active && styles.compactActive]}
        onClick={() => open(target)}
      >
        {icon && <SvgIcon class={styles.compactIcon} name={icon} size={16} />}
        {target.label}
      </ElDropdownItem>
    );

    // 两级下拉的分组名作灰色小字，一层下拉直接列出页面
    const section = (item: NavDropdown | NavMenu, index: number) => [
      ...(index > 0 ? [divider(`${item.label}-before`)] : []),
      <li key={item.label} role="presentation" class={styles.compactHeader}>
        <SvgIcon class={styles.compactIcon} name={item.icon} size={16} />
        {item.label}
      </li>,
      ...(item.kind === 'menu'
        ? item.links.map(target => link(target))
        : item.groups.flatMap(group => [
          // 直接是链接的组不列组名
          ...(group.direct
            ? []
            : [
              <li key={group.label} role="presentation" class={styles.compactGroup}>
                {group.label}
              </li>
            ]),
          ...group.links.map(target => link(target))
        ])),
      ...(index < props.items.length - 1 ? [divider(`${item.label}-after`)] : [])
    ];

    return () => (
      <ElDropdown class={styles.compact} trigger="click" placement="bottom-end">
        {{
          default: () => (
            <button type="button" class={styles.item}>
              <ElIcon>
                <Menu />
              </ElIcon>
              菜单
            </button>
          ),
          dropdown: () => (
            <ElDropdownMenu>
              {props.items.flatMap((item, index) =>
                item.kind === 'link' ? [link(item, item.icon, isNavItemActive(item, route.name))] : section(item, index)
              )}
            </ElDropdownMenu>
          )
        }}
      </ElDropdown>
    );
  }
});
