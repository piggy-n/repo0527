import { Connection } from '@element-plus/icons-vue';
import { MxPanel, MxSplitLayout } from '@mx/ui';
import { ElAlert, ElButton, ElMessage, ElPagination } from 'element-plus';
import { computed, defineComponent } from 'vue';
import { onBeforeRouteLeave, useRouter } from 'vue-router';
import type { ResourceRecord } from '@/features/resource-management/api';
import { DataApplicationDialog } from '@/features/resource-management/components/DataApplicationDialog';
import { DataExtractionDialog } from '@/features/resource-management/components/DataExtractionDialog';
import { DictionaryPickDialog } from '@/features/resource-management/components/DictionaryPickDialog';
import { QueryConfigPanel } from '@/features/resource-management/components/QueryConfigPanel';
import { ResourceDetailPanel } from '@/features/resource-management/components/ResourceDetailPanel';
import { ResourceDirectoryPanel } from '@/features/resource-management/components/ResourceDirectoryPanel';
import { ResourceFilterBar } from '@/features/resource-management/components/ResourceFilterBar';
import { ResourceServiceDialogs } from '@/features/resource-management/components/ResourceServiceDialogs';
import { ResourceTable } from '@/features/resource-management/components/ResourceTable';
import { useDataApplication } from '@/features/resource-management/composables/useDataApplication';
import { useDataExtraction } from '@/features/resource-management/composables/useDataExtraction';
import { useLayerServices } from '@/features/resource-management/composables/useLayerServices';
import { useQueryConfig } from '@/features/resource-management/composables/useQueryConfig';
import { useResourceDetail } from '@/features/resource-management/composables/useResourceDetail';
import { useResourceList } from '@/features/resource-management/composables/useResourceList';
import { useResourceStatus } from '@/features/resource-management/composables/useResourceStatus';
import { ancestorPath, findDirectory } from '@/features/resource-management/directory-tree';
import { useResourceReturnStore } from '@/features/resource-management/store';
import { useSessionStore } from '@/shared/auth/session-store';
import { navigate } from '@/shared/router/navigate';
import { RouteName } from '@/shared/router/route-names';
import styles from './ResourceManagementPage.module.scss';

/**
 * 资源管理（管理员）：左侧资源目录（维护和调入资源在行尾）；右侧是资源列表，查看时换成只读的详情，
 * 查询配置时换成字段的查询配置（每行即时生效，导入也在这里）。写入成功后由查询缓存刷新数据
 */
export const ResourceManagementPage = defineComponent({
  name: 'ResourceManagementPage',
  setup() {
    const router = useRouter();
    const returnStore = useResourceReturnStore();
    const restored = returnStore.consumeRestore();
    const list = useResourceList(restored?.list);
    const { directoryQuery, yearsQuery } = list;
    const detail = useResourceDetail();
    const queryConfig = useQueryConfig(restored?.target);
    // 列表出错或刷新中时显示的状态可能已过时，不能启停
    const status = useResourceStatus(list.resources, () => !list.isError.value && !list.refreshing.value);
    const services = useLayerServices();
    const extraction = useDataExtraction();
    const application = useDataApplication();
    const session = useSessionStore();
    // 查询配置导入中不能离开；会话已结束（退出、过期）时直接放行，回到登录页
    onBeforeRouteLeave(() => !session.isActive() || queryConfig.allowLeave());
    // 当前资源节点的上级路径（如"基础库 / 土地资源"），作为标题的说明
    const parentPath = computed(() => {
      const id = list.directoryId.value;
      return id ? ancestorPath(findDirectory(directoryQuery.data.value ?? [], id)) : '';
    });
    // 查询配置导入期间不能改目录
    const maintenanceDisabled = computed(() => queryConfig.importer.pending.value);

    // 切换目录时先关闭详情和查询配置（导入中不切）。两者同一时间只开一个
    function beforeSelect(id: string): boolean {
      if (id === list.directoryId.value) {
        return true;
      }
      detail.close();
      return queryConfig.close();
    }

    // 去系统管理的字典项管理，选中关联的字典并暂存查询配置上下文以便返回恢复；离开前的确认由路由守卫负责
    async function configureDictionary(dictionaryId: string | null) {
      const currentTarget = queryConfig.target.value;
      if (currentTarget) {
        returnStore.save({
          list: list.snapshot(),
          target: { id: currentTarget.id, name: currentTarget.name, year: currentTarget.year }
        });
      }
      const query = dictionaryId ? { dict: dictionaryId } : {};
      if (!(await navigate(router, { name: RouteName.systemManagementDictionaries, query }))) {
        returnStore.clear();
      }
    }

    function renderMain() {
      if (detail.target.value) {
        return <ResourceDetailPanel owner={detail} />;
      }
      return queryConfig.target.value ? (
        <QueryConfigPanel owner={queryConfig} onConfigureDictionary={id => void configureDictionary(id)} />
      ) : (
        renderList()
      );
    }

    async function toggleStatus(row: ResourceRecord) {
      const result = await status.toggle(row.id);
      if (result?.kind === 'success') {
        ElMessage.success(`「${row.name}」已${result.enabled ? '启用' : '停用'}`);
      } else if (result?.kind === 'error') {
        ElMessage.error(result.message);
      }
    }

    function renderList() {
      return (
        <MxPanel
          headerTone="muted"
          title={list.selectedDirectory.value?.name ?? '资源列表'}
          description={parentPath.value || undefined}
        >
          {{
            actions: () => (
              <ElButton type="primary" icon={Connection} onClick={extraction.start}>
                自助取数
              </ElButton>
            ),
            default: () => [
              <ResourceFilterBar
                class={styles.filters}
                model={list.filterForm}
                years={yearsQuery.data.value ?? []}
                loadingYears={yearsQuery.isLoading.value}
                errorYears={yearsQuery.isError.value}
                disabled={!list.selectedDirectory.value}
                onSearch={list.search}
                onReset={list.resetFilters}
              />,
              yearsQuery.isError.value && (
                <ElAlert class={styles.notice} type="error" closable={false}>
                  年份加载失败
                  <ElButton link type="primary" onClick={() => void yearsQuery.refetch()}>
                    重试年份
                  </ElButton>
                </ElAlert>
              ),
              <ResourceTable
                rows={list.resources.value}
                selected={list.selectedDirectory.value !== null}
                initialLoading={list.initialLoading.value}
                refreshing={list.refreshing.value}
                error={list.isError.value}
                statusPending={id => status.pending.has(id)}
                serviceCount={services.count}
                onToggle={row => void toggleStatus(row)}
                onRetry={() => void list.refresh()}
                onView={detail.open}
                onConfigure={queryConfig.open}
                onApply={application.start}
                onListServices={services.openList}
                onAddService={services.openForm}
              />
            ],
            footer: () => (
              <ElPagination
                class="pagination-wrap"
                currentPage={list.pageNum.value}
                pageSize={list.pageSize.value}
                total={list.total.value}
                pageSizes={[10, 20, 50, 100]}
                pagerCount={5}
                layout="total, sizes, prev, pager, next, jumper"
                onUpdate:current-page={(page: number) => {
                  list.pageNum.value = page;
                }}
                onUpdate:page-size={list.changePageSize}
              />
            )
          }}
        </MxPanel>
      );
    }

    return () => (
      <>
        <MxSplitLayout asideLabel="资源目录">
          {{
            aside: () => (
              <ResourceDirectoryPanel
                nodes={directoryQuery.data.value ?? []}
                selected={list.directoryId.value ?? undefined}
                loading={directoryQuery.isLoading.value}
                error={directoryQuery.isError.value}
                maintenanceDisabled={maintenanceDisabled.value}
                beforeSelect={beforeSelect}
                onSelect={list.selectDirectory}
                onRetry={() => void directoryQuery.refetch()}
              />
            ),
            default: renderMain
          }}
        </MxSplitLayout>
        <DictionaryPickDialog owner={queryConfig} />
        <ResourceServiceDialogs owner={services} />
        <DataExtractionDialog owner={extraction} />
        <DataApplicationDialog owner={application} />
      </>
    );
  }
});
