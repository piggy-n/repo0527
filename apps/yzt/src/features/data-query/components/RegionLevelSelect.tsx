import { ArrowDown, ArrowRight, CircleClose, Search } from '@element-plus/icons-vue';
import { useEventListener } from '@vueuse/core';
import { ElCheckbox, ElIcon, ElInput, ElPopover, ElTooltip } from 'element-plus';
import { computed, defineComponent, type PropType, ref, watch } from 'vue';
import { MAP_TOOLTIP_PROPS } from '@/shared/map/tooltip';
import {
  regionSelectionLevelOf,
  type SelectableCustomRegionScope,
  toggleAllCustomCities,
  toggleAllCustomDistricts,
  toggleCustomRegionCode
} from '../stat-region';
import styles from './RegionLevelSelect.module.scss';

/**
 * 自定义统计行政区划同级多选器：
 * - 省级快照展示「设区市 | 区县」两列，市级快照展示单列区县；每列顶部带「全选」复选框；
 * - 勾选设区市仅选该市本身、不联动下属区县；
 * - 禁止跨级混选：已选某一层级后另一层级置灰禁用（仍可点设区市行浏览并跨市勾选同级区县）
 */
export const RegionLevelSelect = defineComponent({
  name: 'RegionLevelSelect',
  props: {
    scope: { type: Object as PropType<SelectableCustomRegionScope>, required: true },
    modelValue: { type: Array as PropType<readonly string[]>, required: true },
    disabled: { type: Boolean, default: false }
  },
  emits: {
    'update:modelValue': (codes: readonly string[]) => Array.isArray(codes)
  },
  setup(props, { emit }) {
    const popover = ref<InstanceType<typeof ElPopover>>();
    const triggerRef = ref<HTMLButtonElement>();
    const open = ref(false);
    const keyword = ref('');
    const expandedCityCode = ref('');

    useEventListener(document, 'keydown', (event: KeyboardEvent) => {
      if (open.value && event.key === 'Escape') {
        event.preventDefault();
        popover.value?.hide();
        triggerRef.value?.focus();
      }
    });

    watch(
      () => props.disabled,
      disabled => {
        if (disabled && open.value) {
          popover.value?.hide();
        }
      }
    );

    const selectedSet = computed(() => new Set(props.modelValue));
    const lockedLevel = computed(() => regionSelectionLevelOf(props.scope, props.modelValue));
    const cityDisabled = computed(() => lockedLevel.value === 'district');
    const districtDisabled = computed(() => lockedLevel.value === 'city');

    function pickInitialExpandedCity(): string {
      if (props.scope.levelMode !== 'two-level') {
        return '';
      }
      const selected = selectedSet.value;
      const cityWithSelectedDistrict = props.scope.options.find(city =>
        (city.children ?? []).some(district => selected.has(district.value))
      );
      if (cityWithSelectedDistrict) {
        return cityWithSelectedDistrict.value;
      }
      const firstSelectedCity = props.scope.options.find(city => selected.has(city.value));
      return firstSelectedCity?.value ?? props.scope.options[0]?.value ?? '';
    }

    const activeCity = computed(() => {
      if (props.scope.levelMode !== 'two-level') {
        return null;
      }
      return (
        props.scope.options.find(option => option.value === expandedCityCode.value) ?? props.scope.options[0] ?? null
      );
    });

    const trimmedKeyword = computed(() => keyword.value.trim().toLowerCase());

    const filteredCities = computed(() => {
      if (props.scope.levelMode !== 'two-level') {
        return [];
      }
      const word = trimmedKeyword.value;
      if (word === '') {
        return props.scope.options;
      }
      return props.scope.options.filter(
        city =>
          city.label.toLowerCase().includes(word) ||
          (city.children ?? []).some(district => district.label.toLowerCase().includes(word))
      );
    });

    const filteredDistricts = computed(() => {
      const word = trimmedKeyword.value;
      if (props.scope.levelMode === 'district-only') {
        return word === ''
          ? props.scope.options
          : props.scope.options.filter(district => district.label.toLowerCase().includes(word));
      }
      const city = activeCity.value;
      if (!city) {
        return [];
      }
      const list = city.children ?? [];
      if (word === '' || city.label.toLowerCase().includes(word)) {
        return list;
      }
      return list.filter(district => district.label.toLowerCase().includes(word));
    });

    // 搜索仅命中某个非当前展开市或其区县时，自动将右列切到首个匹配市，方便直接勾选
    watch(filteredCities, cities => {
      if (props.scope.levelMode === 'two-level' && cities.length > 0) {
        if (!cities.some(city => city.value === expandedCityCode.value)) {
          expandedCityCode.value = cities[0]?.value ?? '';
        }
      }
    });

    const selectedNames = computed(() =>
      props.modelValue.map(code => props.scope.codeToName.get(code) ?? code)
    );

    const summaryTooltip = computed(() => selectedNames.value.join('、'));

    const cityCheckedCount = computed(() => {
      if (props.scope.levelMode !== 'two-level') {
        return 0;
      }
      const selected = selectedSet.value;
      return props.scope.options.filter(city => selected.has(city.value)).length;
    });

    const currentDistrictList = computed(() =>
      props.scope.levelMode === 'district-only' ? props.scope.options : (activeCity.value?.children ?? [])
    );

    const currentDistrictCheckedCount = computed(() => {
      const selected = selectedSet.value;
      return currentDistrictList.value.filter(district => selected.has(district.value)).length;
    });

    const handleClear = (event: MouseEvent) => {
      event.stopPropagation();
      if (props.disabled || props.modelValue.length === 0) {
        return;
      }
      emit('update:modelValue', []);
    };

    const handleToggleCode = (code: string) => {
      if (props.disabled) {
        return;
      }
      const next = toggleCustomRegionCode(props.scope, props.modelValue, code);
      if (next !== props.modelValue) {
        emit('update:modelValue', next);
      }
    };

    const handleToggleAllCities = () => {
      if (props.disabled || cityDisabled.value) {
        return;
      }
      const next = toggleAllCustomCities(props.scope, props.modelValue);
      if (next !== props.modelValue) {
        emit('update:modelValue', next);
      }
    };

    const handleToggleAllDistricts = () => {
      if (props.disabled || districtDisabled.value) {
        return;
      }
      const cityCode = props.scope.levelMode === 'two-level' ? activeCity.value?.value : undefined;
      const next = toggleAllCustomDistricts(props.scope, props.modelValue, cityCode);
      if (next !== props.modelValue) {
        emit('update:modelValue', next);
      }
    };

    const renderTwoLevelColumns = () => {
      const totalCities = props.scope.options.length;
      const allCitiesChecked = totalCities > 0 && cityCheckedCount.value === totalCities;
      const citiesIndeterminate = cityCheckedCount.value > 0 && !allCitiesChecked;

      const totalDistricts = currentDistrictList.value.length;
      const allDistrictsChecked = totalDistricts > 0 && currentDistrictCheckedCount.value === totalDistricts;
      const districtsIndeterminate = currentDistrictCheckedCount.value > 0 && !allDistrictsChecked;

      const selected = selectedSet.value;
      const activeCode = activeCity.value?.value ?? '';

      return (
        <div class={styles.columns}>
          <div class={styles.column} data-region-column="city">
            <div class={styles.colHead}>
              <ElCheckbox
                class={styles.checkAll}
                modelValue={allCitiesChecked}
                indeterminate={citiesIndeterminate}
                disabled={cityDisabled.value}
                data-region-select-all="city"
                onUpdate:modelValue={handleToggleAllCities}
              >
                全选
              </ElCheckbox>
              {cityDisabled.value ? (
                <ElTooltip {...MAP_TOOLTIP_PROPS} content="同次统计仅支持同级多选，清空区县后可选市级" placement="top">
                  <span class={[styles.colTag, styles.lockedTag]} data-region-level-locked="city">
                    已选区县
                  </span>
                </ElTooltip>
              ) : (
                <span class={styles.colTag}>
                  {cityCheckedCount.value}/{totalCities}
                </span>
              )}
            </div>
            <ul class={styles.list} role="listbox" aria-label="设区市">
              {filteredCities.value.map(city => {
                const subCount = (city.children ?? []).filter(district => selected.has(district.value)).length;
                const expanded = city.value === activeCode;
                const checked = selected.has(city.value);
                return (
                  <li
                    key={city.value}
                    class={[styles.item, expanded && styles.itemExpanded]}
                    data-region-city={city.value}
                    onClick={() => {
                      expandedCityCode.value = city.value;
                    }}
                  >
                    <span class={styles.checkboxWrap} onClick={(event: MouseEvent) => event.stopPropagation()}>
                      <ElCheckbox
                        class={styles.checkbox}
                        modelValue={checked}
                        disabled={cityDisabled.value}
                        aria-label={city.label}
                        data-region-check={city.value}
                        onUpdate:modelValue={() => handleToggleCode(city.value)}
                      />
                    </span>
                    <span class={styles.itemName} title={city.label}>
                      {city.label}
                    </span>
                    {subCount > 0 && (
                      <span class={styles.subCount} data-region-sub-count={city.value}>
                        {subCount}
                      </span>
                    )}
                    <ElIcon class={styles.arrowIcon}>
                      <ArrowRight />
                    </ElIcon>
                  </li>
                );
              })}
              {filteredCities.value.length === 0 && <li class={styles.empty}>无匹配设区市</li>}
            </ul>
          </div>

          <div class={styles.column} data-region-column="district">
            <div class={styles.colHead}>
              <ElCheckbox
                class={styles.checkAll}
                modelValue={allDistrictsChecked}
                indeterminate={districtsIndeterminate}
                disabled={districtDisabled.value || totalDistricts === 0}
                data-region-select-all="district"
                onUpdate:modelValue={handleToggleAllDistricts}
              >
                全选
              </ElCheckbox>
              {districtDisabled.value ? (
                <ElTooltip {...MAP_TOOLTIP_PROPS} content="同次统计仅支持同级多选，清空市级后可选区县" placement="top">
                  <span class={[styles.colTag, styles.lockedTag]} data-region-level-locked="district">
                    已选市级
                  </span>
                </ElTooltip>
              ) : (
                <span class={styles.colTag}>
                  {currentDistrictCheckedCount.value}/{totalDistricts}
                </span>
              )}
            </div>
            <ul class={styles.list} role="listbox" aria-label="区县">
              {filteredDistricts.value.map(district => {
                const checked = selected.has(district.value);
                return (
                  <li
                    key={district.value}
                    class={[styles.item, districtDisabled.value && styles.itemDisabled]}
                    data-region-district={district.value}
                    onClick={() => {
                      if (!districtDisabled.value) {
                        handleToggleCode(district.value);
                      }
                    }}
                  >
                    <span class={styles.checkboxWrap} onClick={(event: MouseEvent) => event.stopPropagation()}>
                      <ElCheckbox
                        class={styles.checkbox}
                        modelValue={checked}
                        disabled={districtDisabled.value}
                        aria-label={district.label}
                        data-region-check={district.value}
                        onUpdate:modelValue={() => handleToggleCode(district.value)}
                      />
                    </span>
                    <span class={styles.itemName} title={district.label}>
                      {district.label}
                    </span>
                  </li>
                );
              })}
              {filteredDistricts.value.length === 0 && <li class={styles.empty}>无匹配区县</li>}
            </ul>
          </div>
        </div>
      );
    };

    const renderDistrictOnlyColumn = () => {
      const totalDistricts = currentDistrictList.value.length;
      const allDistrictsChecked = totalDistricts > 0 && currentDistrictCheckedCount.value === totalDistricts;
      const districtsIndeterminate = currentDistrictCheckedCount.value > 0 && !allDistrictsChecked;
      const selected = selectedSet.value;

      return (
        <div class={styles.columns}>
          <div class={[styles.column, styles.singleColumn]} data-region-column="district">
            <div class={styles.colHead}>
              <ElCheckbox
                class={styles.checkAll}
                modelValue={allDistrictsChecked}
                indeterminate={districtsIndeterminate}
                disabled={totalDistricts === 0}
                data-region-select-all="district"
                onUpdate:modelValue={handleToggleAllDistricts}
              >
                全选
              </ElCheckbox>
              <span class={styles.colTag}>
                {currentDistrictCheckedCount.value}/{totalDistricts}
              </span>
            </div>
            <ul class={styles.list} role="listbox" aria-label="区县">
              {filteredDistricts.value.map(district => {
                const checked = selected.has(district.value);
                return (
                  <li
                    key={district.value}
                    class={styles.item}
                    data-region-district={district.value}
                    onClick={() => handleToggleCode(district.value)}
                  >
                    <span class={styles.checkboxWrap} onClick={(event: MouseEvent) => event.stopPropagation()}>
                      <ElCheckbox
                        class={styles.checkbox}
                        modelValue={checked}
                        aria-label={district.label}
                        data-region-check={district.value}
                        onUpdate:modelValue={() => handleToggleCode(district.value)}
                      />
                    </span>
                    <span class={styles.itemName} title={district.label}>
                      {district.label}
                    </span>
                  </li>
                );
              })}
              {filteredDistricts.value.length === 0 && <li class={styles.empty}>无匹配区县</li>}
            </ul>
          </div>
        </div>
      );
    };

    const renderPopoverBody = () => (
      <div class={styles.popoverBody} data-region-level-popover>
        <div class={styles.searchBar}>
          <ElInput
            modelValue={keyword.value}
            size="small"
            clearable
            prefixIcon={Search}
            placeholder={props.scope.levelMode === 'two-level' ? '搜索设区市或区县' : '搜索区县名称'}
            aria-label="搜索行政区划"
            onUpdate:modelValue={(value: string) => (keyword.value = value)}
          />
          <button
            type="button"
            class={styles.clearTextBtn}
            disabled={props.modelValue.length === 0}
            data-region-clear-all
            onClick={() => emit('update:modelValue', [])}
          >
            清空
          </button>
        </div>
        {props.scope.levelMode === 'two-level' ? renderTwoLevelColumns() : renderDistrictOnlyColumn()}
      </div>
    );

    return () => {
      const names = selectedNames.value;
      const firstName = names[0];
      const extraCount = names.length - 1;
      const width = props.scope.levelMode === 'two-level' ? 352 : 224;

      const trigger = (
        <button
          ref={triggerRef}
          type="button"
          class={[styles.trigger, open.value && styles.triggerOpen, props.disabled && styles.triggerDisabled]}
          disabled={props.disabled}
          aria-label="行政区划"
          aria-expanded={open.value}
          data-custom-region-trigger
        >
          <span class={styles.tags}>
            {firstName === undefined ? (
              <span class={styles.placeholder}>{props.scope.placeholder}</span>
            ) : (
              <>
                <span class={styles.tag} data-region-tag-first>
                  {firstName}
                </span>
                {extraCount > 0 && (
                  <span class={styles.countTag} data-region-tag-extra>
                    +{extraCount}
                  </span>
                )}
              </>
            )}
          </span>
          {names.length > 0 && !props.disabled && (
            <span
              class={styles.clearIcon}
              role="button"
              aria-label="清空已选行政区划"
              data-region-trigger-clear
              onClick={handleClear}
            >
              <ElIcon>
                <CircleClose />
              </ElIcon>
            </span>
          )}
          <ElIcon class={[styles.chevron, open.value && styles.chevronOpen]}>
            <ArrowDown />
          </ElIcon>
        </button>
      );

      return (
        <ElPopover
          ref={popover}
          role="dialog"
          trigger="click"
          placement="top-start"
          width={width}
          disabled={props.disabled}
          popperClass={styles.popper}
          onBefore-enter={() => {
            keyword.value = '';
            expandedCityCode.value = pickInitialExpandedCity();
            open.value = true;
          }}
          onBefore-leave={() => {
            open.value = false;
          }}
        >
          {{
            reference: () => (
              <span class={styles.host} data-custom-region-select>
                {names.length > 1 ? (
                  <ElTooltip {...MAP_TOOLTIP_PROPS} content={summaryTooltip.value} placement="top" disabled={open.value}>
                    {trigger}
                  </ElTooltip>
                ) : (
                  trigger
                )}
              </span>
            ),
            default: renderPopoverBody
          }}
        </ElPopover>
      );
    };
  }
});
