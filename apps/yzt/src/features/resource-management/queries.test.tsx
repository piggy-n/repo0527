import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineComponent } from 'vue';
import { Role } from '@/shared/auth/roles';
import { useSessionStore } from '@/shared/auth/session-store';
import { createTestJwtExpiringAt } from '@/shared/auth/testing';
import * as api from './api';
import {
  resourceManagementKeys,
  useFieldStatusMutation,
  useResourceDirectoryMutation,
  useResourceImportMutation,
  useResourceStatusMutation
} from './queries';

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('资源写入的会话边界', () => {
  it.each(['directory', 'status', 'fieldStatus', 'import'] as const)('%s 调度前换会话不发送旧操作', async kind => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const session = useSessionStore();
    const token = createTestJwtExpiringAt(Date.now() + 3600000);
    session.start({ token, user: { loginName: 'first', role: Role.admin } });
    const queryClient = new QueryClient();
    const requests = [
      vi.spyOn(api, 'changeResourceDirectory').mockResolvedValue(undefined),
      vi.spyOn(api, 'setResourceStatus').mockResolvedValue(undefined),
      vi.spyOn(api, 'setResourceFieldStatus').mockResolvedValue(undefined),
      vi.spyOn(api, 'importResourceExcel').mockResolvedValue(undefined)
    ];
    let submit!: () => Promise<unknown>;
    const wrapper = mount(
      defineComponent(() => {
        const directory = useResourceDirectoryMutation();
        const status = useResourceStatusMutation();
        const fieldStatus = useFieldStatusMutation();
        const importer = useResourceImportMutation();
        const operations = {
          directory: () => directory.mutateAsync({ change: { kind: 'remove', id: 'one' }, token }),
          status: () => status.mutateAsync({ id: 'one', enabled: true, token }),
          fieldStatus: () => fieldStatus.mutateAsync({ layerId: 'layer-1', attrId: 'attr-1', enabled: false, token }),
          import: () =>
            importer.mutateAsync({
              input: { file: new File(['test'], 'test.xlsx'), year: 2026, layerId: 'layer-1' },
              token,
              onProgress: () => undefined
            })
        };
        submit = operations[kind];
        return () => null;
      }),
      { global: { plugins: [pinia, [VueQueryPlugin, { queryClient }]] } }
    );
    try {
      const done = submit();
      session.start({
        token: createTestJwtExpiringAt(Date.now() + 7200000),
        user: { loginName: 'second', role: Role.admin }
      });
      await expect(done).rejects.toMatchObject({ kind: 'canceled' });
      for (const request of requests) {
        expect(request).not.toHaveBeenCalled();
      }
    } finally {
      wrapper.unmount();
      queryClient.clear();
    }
  });

  it('字段启停响应返回前已换会话，不把旧结果写进新会话缓存', async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const session = useSessionStore();
    const token = createTestJwtExpiringAt(Date.now() + 3600000);
    session.start({ token, user: { loginName: 'first', role: Role.admin } });
    const queryClient = new QueryClient();
    let release!: () => void;
    vi.spyOn(api, 'setResourceFieldStatus').mockImplementation(
      () => new Promise<void>(resolve => {
        release = resolve;
      })
    );
    let submit!: () => Promise<unknown>;
    const wrapper = mount(
      defineComponent(() => {
        const fieldStatus = useFieldStatusMutation();
        submit = () => fieldStatus.mutateAsync({ layerId: 'layer-1', attrId: 'attr-1', enabled: false, token });
        return () => null;
      }),
      { global: { plugins: [pinia, [VueQueryPlugin, { queryClient }]] } }
    );
    try {
      const done = submit();
      await vi.waitFor(() => expect(release).toBeDefined());
      session.start({
        token: createTestJwtExpiringAt(Date.now() + 7200000),
        user: { loginName: 'second', role: Role.admin }
      });
      const cached: api.ResourceFieldConfig[] = [
        {
          attrId: 'attr-1',
          code: 'BSM',
          name: '标识码',
          fieldType: 'Long',
          enabled: true,
          important: false,
          dictionaryId: null,
          dictionaryName: null,
          control: 'INPUT'
        }
      ];
      queryClient.setQueryData(resourceManagementKeys.config('layer-1'), cached);
      release();
      await done;
      expect(queryClient.getQueryData<api.ResourceFieldConfig[]>(resourceManagementKeys.config('layer-1'))).toEqual(
        cached
      );
    } finally {
      wrapper.unmount();
      queryClient.clear();
    }
  });

  it('字段启停成功时在途的旧配置晚到：不把改动冲回去', async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const session = useSessionStore();
    const token = createTestJwtExpiringAt(Date.now() + 3600000);
    session.start({ token, user: { loginName: 'first', role: Role.admin } });
    const queryClient = new QueryClient();
    const field: api.ResourceFieldConfig = {
      attrId: 'attr-1',
      code: 'BSM',
      name: '标识码',
      fieldType: 'Long',
      enabled: true,
      important: false,
      dictionaryId: null,
      dictionaryName: null,
      control: 'INPUT'
    };
    const key = resourceManagementKeys.config('layer-1');
    queryClient.setQueryData(key, [field]);
    // 写入以前发出的重读：读到的是写入以前的配置，等用例放行才返回
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const stale = queryClient
      .query({
        queryKey: key,
        queryFn: async () => {
          await gate;
          return [field];
        }
      })
      .catch(() => undefined);
    vi.spyOn(api, 'setResourceFieldStatus').mockResolvedValue(undefined);
    let submit!: () => Promise<unknown>;
    const wrapper = mount(
      defineComponent(() => {
        const fieldStatus = useFieldStatusMutation();
        submit = () => fieldStatus.mutateAsync({ layerId: 'layer-1', attrId: 'attr-1', enabled: false, token });
        return () => null;
      }),
      { global: { plugins: [pinia, [VueQueryPlugin, { queryClient }]] } }
    );
    try {
      await submit();
      release();
      await stale;
      expect(queryClient.getQueryData<api.ResourceFieldConfig[]>(key)?.[0]?.enabled).toBe(false);
    } finally {
      wrapper.unmount();
      queryClient.clear();
    }
  });
});
