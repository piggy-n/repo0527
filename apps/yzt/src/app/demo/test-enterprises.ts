import type { DemoEnterprise } from './enterprise-data';

// 测试用的几家企业：属性的写法同 decodeEnterprises 的结果

const guidOf = (index: number) => index.toString(16).padStart(32, '0');

function enterprise(index: number, name: string, uscc: string, lngLat: readonly [number, number]): DemoEnterprise {
  const guid = guidOf(index);
  return {
    guid,
    lngLat,
    parcel: null,
    properties: { guid, qymc: name, uscc, hylb: '通用设备制造业', djzt: '正常经营（开业/存续）', zczb: '50万(元)', zczb_num: 50 }
  };
}

export const TEST_ENTERPRISES: readonly DemoEnterprise[] = [
  enterprise(1, '无锡华科机械有限公司', '91320214MA1111111A', [120.35, 31.5]),
  enterprise(2, '无锡华科电子有限公司', '91320214MA2222222B', [120.351, 31.501]),
  enterprise(3, '宿迁恒信汽车部件有限公司', '91321302MA3333333C', [118.3, 33.9]),
  // 名称里有单引号：条件里写成两个
  enterprise(4, "无锡奥'利新材料有限公司", '91320214MA4444444D', [120.352, 31.502])
];
