import 'element-plus/dist/index.css';
import './styles/index.scss';
import { mount, type VueWrapper } from '@vue/test-utils';
import { ElTable, ElTableColumn } from 'element-plus';
import { afterEach, describe, expect, it } from 'vitest';
import { defineComponent } from 'vue';
import { required } from '@/shared/testing/required';

const mounted: VueWrapper[] = [];
const hosts: HTMLElement[] = [];

afterEach(() => {
  mounted.splice(0).forEach(wrapper => wrapper.unmount());
  hosts.splice(0).forEach(host => host.remove());
});

describe('表格的全局主题样式', () => {
  it('关闭单元格背景过渡，避免行重排时在 Chromium 绘制层残留悬停底色', async () => {
    const host = document.body.appendChild(document.createElement('div'));
    hosts.push(host);
    host.style.width = '600px';

    const wrapper = mount(
      defineComponent(() => () => (
        <ElTable
          data={[
            { id: '1', code: 'PRCTAG' },
            { id: '2', code: 'SETS' }
          ]}
          rowKey="id"
        >
          <ElTableColumn prop="code" label="字段代码" />
        </ElTable>
      )),
      { attachTo: host }
    );
    mounted.push(wrapper);

    await expect.poll(() => host.querySelectorAll('.el-table__body tr').length).toBe(2);
    const table = required(host.querySelector<HTMLElement>('.el-table'), '表格根元素');
    const cell = required(host.querySelector<HTMLElement>('.el-table__body td.el-table__cell'), '表体单元格');
    expect(table.classList.contains('el-table--enable-row-transition')).toBe(true);
    expect(getComputedStyle(cell).transitionProperty).toBe('none');
  });
});
