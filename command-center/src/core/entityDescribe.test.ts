import test from 'node:test';
import assert from 'node:assert/strict';
import { describeEntity } from './entityDescribe';
import { entitySummary } from './changeSheet';
import { CadEntity } from './cadTypes';

const base = { id: 'e', sourceStepId: 's1' };

test('CAD_TANK 上的矩形/圆按构筑物措辞，不再念成机械基板', () => {
  const tank = {
    ...base,
    kind: 'plate',
    layer: 'CAD_TANK',
    x: -3000,
    y: -2000,
    width: 6000,
    height: 4000,
    cornerRadius: 0,
  } as CadEntity;
  assert.equal(describeEntity(tank), '构筑物池体框 6000×4000 图形单位 @ 池心 (0, 0)');

  const round: CadEntity = {
    ...base,
    kind: 'circle',
    layer: 'CAD_TANK',
    cx: 27000,
    cy: 0,
    diameter: 12000,
    role: 'mounting_hole',
  };
  assert.equal(describeEntity(round), '圆池 Ø12000 图形单位 @ (27000, 0)');
});

test('机械装载层保留原措辞（不误伤兼容资产）', () => {
  const plate: CadEntity = {
    ...base,
    kind: 'plate',
    layer: 'CAD_OUTLINE',
    x: 0,
    y: 0,
    width: 200,
    height: 120,
    cornerRadius: 10,
  };
  assert.equal(describeEntity(plate), '矩形基板 200×120 mm · 倒圆 R10 mm');

  const hole: CadEntity = {
    ...base,
    kind: 'circle',
    layer: 'CAD_HOLES',
    cx: 50,
    cy: 50,
    diameter: 12,
    role: 'center_bore',
  };
  assert.equal(describeEntity(hole), '主轴定位孔 Ø12 mm @ (50, 50)');
});

test('箭头按图层分流：CAD_ELEV=标高符号 ▽，CAD_PIPE=流向箭头', () => {
  const elev: CadEntity = {
    ...base,
    kind: 'arrow',
    layer: 'CAD_ELEV',
    x: 9000,
    y: 4350,
    size: 200,
    direction: 'down',
  };
  assert.equal(describeEntity(elev), '标高符号 ▽ @ (9000, 4350)');

  const flow: CadEntity = {
    ...base,
    kind: 'arrow',
    layer: 'CAD_PIPE',
    x: 0,
    y: 0,
    size: 300,
    direction: 'right',
  };
  assert.equal(describeEntity(flow), '流向箭头 300 图形单位 朝右 @ (0, 0)');
});

test('线类按图层分流：CAD_ELEV=标高线，其余=管线段', () => {
  const elevLine: CadEntity = {
    ...base,
    kind: 'line',
    layer: 'CAD_ELEV',
    x1: 0,
    y1: 4500,
    x2: 1000,
    y2: 4500,
  };
  assert.equal(describeEntity(elevLine), '标高线 (0, 4500) → (1000, 4500)');

  const pipe: CadEntity = {
    ...base,
    kind: 'line',
    layer: 'CAD_PIPE',
    x1: 3000,
    y1: 0,
    x2: 6000,
    y2: 0,
  };
  assert.equal(describeEntity(pipe), '管线段 (3000, 0) → (6000, 0)');
});

test('文本/中心线/标注/槽/口袋腔措辞保持稳定', () => {
  const text: CadEntity = {
    ...base,
    kind: 'text',
    layer: 'CAD_TEXT',
    x: 0,
    y: 6000,
    height: 300,
    content: '进水 COD 800 → 出水 COD ≤ 80',
  };
  assert.equal(describeEntity(text), '文本 "进水 COD 800 → 出水 COD ≤ 80" @ (0, 6000)');

  const cl: CadEntity = {
    ...base,
    kind: 'centerline',
    layer: 'CAD_CENTER',
    x1: -3500,
    y1: 0,
    x2: 3500,
    y2: 0,
  };
  assert.equal(describeEntity(cl), '基准中心线 (-3500, 0) → (3500, 0)');

  const dim: CadEntity = {
    ...base,
    kind: 'dimension',
    layer: 'CAD_DIM',
    axis: 'horizontal',
    x1: -3000,
    y1: -2000,
    x2: 3000,
    y2: -2000,
    offset: 1000,
    label: '6000 mm',
  };
  assert.equal(describeEntity(dim), '外廓标注 6000 mm（水平）');

  const slot: CadEntity = {
    ...base,
    kind: 'slot',
    layer: 'CAD_SLOTS',
    cx: 0,
    cy: 0,
    length: 40,
    width: 10,
    orientation: 'vertical',
  };
  assert.equal(describeEntity(slot), '腰形槽 40×10 mm（垂直）@ (0, 0)');

  const pocket: CadEntity = {
    ...base,
    kind: 'pocket',
    layer: 'CAD_POCKET',
    x: 0,
    y: 0,
    width: 60,
    height: 40,
  };
  assert.equal(describeEntity(pocket), '矩形口袋腔 60×40 mm @ 中心 (30, 20)');
});

test('改图单与视口检查器共用唯一真源', () => {
  for (const e of [
    {
      ...base,
      kind: 'plate',
      layer: 'CAD_TANK',
      x: 0,
      y: 0,
      width: 6000,
      height: 4000,
      cornerRadius: 0,
    },
    { ...base, kind: 'arrow', layer: 'CAD_ELEV', x: 0, y: 4500, size: 200, direction: 'down' },
    { ...base, kind: 'line', layer: 'CAD_PIPE', x1: 0, y1: 0, x2: 3000, y2: 0 },
  ] as CadEntity[]) {
    assert.equal(entitySummary(e), describeEntity(e));
  }
});
