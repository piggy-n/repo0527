import { defineComponent } from 'vue';
import { RouterLink } from 'vue-router';
import { RouteName } from '@/shared/router/route-names';
import { DataQueryPage } from '../../data-query/DataQueryPage';
import styles from './DevDataQueryPage.module.scss';

/**
 * 数据查询的实测页：挂真实的页面，请求真实的资源目录、查询接口和瓦片，不登录；
 * 未登录时后端拒绝的接口（导出等）在登录后的业务页验收
 */
export const DevDataQueryPage = defineComponent({
  name: 'DevDataQueryPage',
  setup() {
    return () => (
      <div class={styles.root}>
        <div class={styles.bar}>
          <strong>数据查询实测</strong>
          <span>真实接口，不登录</span>
          <RouterLink class={styles.link} to={{ name: RouteName.devTheme }}>
            主题预览
          </RouterLink>
        </div>
        <div class={styles.stage}>
          <DataQueryPage />
        </div>
      </div>
    );
  }
});
