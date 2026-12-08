import type { CameraState } from '@mx/map-core';
import { provideMap } from '@mx/map-vue';
import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { defineComponent } from 'vue';
import { required } from '@/shared/testing/required';
import { IndustryStatsSample } from './IndustryStatsSample';

const CAMERA: CameraState = { center: [119.4, 32.9], zoom: 7, bearing: 0, pitch: 0 };

describe('IndustryStatsSample', () => {
  it('关掉统计后能从"打开"再打开', async () => {
    const Page = defineComponent(() => {
      provideMap({ groups: [], camera: CAMERA });
      return () => <IndustryStatsSample />;
    });
    const wrapper = mount(Page);
    const reopen = () =>
      required(
        wrapper.findAll('button').find(button => button.text() === '打开'),
        '打开统计的按钮'
      );

    expect(reopen().attributes('disabled')).toBeDefined();
    await wrapper.get('[aria-label^="关闭"]').trigger('click');
    expect(wrapper.find('[data-panel="industry-stats"]').exists()).toBe(false);

    await reopen().trigger('click');

    expect(wrapper.find('[data-panel="industry-stats"]').exists()).toBe(true);
    expect(reopen().attributes('disabled')).toBeDefined();
  });
});
