import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSkeletonPlan } from './skeletonParser';

/** HANDOFF 验收标准对应的验收提示词：基板 180×120 第一位、倒圆 R8、
 *  主孔 Ø28@Y+10、孔阵 2×2 Ø6 边距 15、中心线、垂直标注——全链确定性达成 */
const ACCEPTANCE_PROMPT =
  '设计一块 180x120mm 的传感器安装基板：第一步生成基板轮廓，四角倒圆 R8，中心 Y=+10 处开 Ø28mm 镜头过孔，四角 2x2 布置 Ø6mm 安装孔（边距 15mm），然后生成中心线和垂直高度标注。';

test('验收提示词：确定性直出完整模块链（原 LLM 无法达成的标准）', () => {
  const plan = parseSkeletonPlan(ACCEPTANCE_PROMPT);
  assert.ok(plan);
  assert.match(plan.intentSummary, /确定性解析/);
  assert.deepEqual(
    plan.steps.map((s) => s.moduleId),
    [
      'DRAW_BASE_PLATE',
      'ADD_CORNER_FILLET',
      'CUT_CENTER_BORE',
      'ARRAY_MOUNTING_HOLES',
      'ADD_CENTERLINES',
      'ADD_LINEAR_DIMENSION',
    ]
  );
  const [plate, fillet, bore, array, , dim] = plan.steps;
  assert.deepEqual(plate.params, { width: 180, height: 120, layer: 'CAD_OUTLINE' });
  assert.deepEqual(fillet.params, { radius: 8 });
  assert.deepEqual(bore.params, { diameter: 28, offsetX: 0, offsetY: 10, layer: 'CAD_HOLES' });
  assert.deepEqual(array.params, { diameter: 6, edgeMargin: 15, rows: 2, cols: 2, layer: 'CAD_HOLES' });
  assert.deepEqual(dim.params, { axis: 'vertical', offset: 24, layer: 'CAD_DIM' });
});

test('简单需求：单块基板', () => {
  const plan = parseSkeletonPlan('帮我生成一块 200x140mm 的基板');
  assert.ok(plan);
  assert.equal(plan.steps.length, 1);
  assert.equal(plan.steps[0].moduleId, 'DRAW_BASE_PLATE');
  assert.equal(plan.steps[0].params.width, 200);
  assert.equal(plan.steps[0].params.height, 140);
});

test('带槽与偏移：负 Y 偏移与方向识别', () => {
  const plan = parseSkeletonPlan(
    '生成一块 300x180mm 的导轨底板，四角倒圆 R10，下部 Y=-42 处开 90x14mm 的水平腰形槽，生成中心线。'
  );
  assert.ok(plan);
  const slot = plan.steps.find((s) => s.moduleId === 'CUT_KEYWAY_SLOT');
  assert.ok(slot);
  assert.deepEqual(slot.params, {
    length: 90,
    width: 14,
    offsetX: 0,
    offsetY: -42,
    orientation: 'horizontal',
    layer: 'CAD_SLOTS',
  });
  const fillet = plan.steps.find((s) => s.moduleId === 'ADD_CORNER_FILLET');
  assert.equal(fillet?.params.radius, 10);
});

test('双标注：水平与垂直并存', () => {
  const plan = parseSkeletonPlan(
    '设计一块 220x160mm 基板，四角倒圆 R12，生成水平外廓标注和垂直高度标注。'
  );
  assert.ok(plan);
  const dims = plan.steps.filter((s) => s.moduleId === 'ADD_LINEAR_DIMENSION');
  assert.deepEqual(
    dims.map((s) => s.params.axis),
    ['vertical', 'horizontal']
  );
});

test('Ø 符号变体：φ 与"直径"写法', () => {
  const plan = parseSkeletonPlan('设计一块 150x100mm 基板，中心开 φ20mm 定位孔。');
  assert.ok(plan);
  const bore = plan.steps.find((s) => s.moduleId === 'CUT_CENTER_BORE');
  assert.equal(bore?.params.diameter, 20);
  const plan2 = parseSkeletonPlan('设计一块 150x100mm 基板，中心开直径 20mm 定位孔。');
  const bore2 = plan2?.steps.find((s) => s.moduleId === 'CUT_CENTER_BORE');
  assert.equal(bore2?.params.diameter, 20);
});

test('孔阵缺省边距：自动取安全默认（Ø/2 + 8）', () => {
  const plan = parseSkeletonPlan('设计一块 200x140mm 基板，四角 2x2 布置 Ø10mm 安装孔。');
  const array = plan?.steps.find((s) => s.moduleId === 'ARRAY_MOUNTING_HOLES');
  assert.equal(array?.params.edgeMargin, 13); // ceil(10/2 + 8)
});

test('无尺寸对 → 回退 LLM（返回 null）', () => {
  assert.equal(parseSkeletonPlan('帮我设计一个法兰'), null);
  assert.equal(parseSkeletonPlan('画一个漂亮的零件'), null);
});

test('尺寸小于门禁下限 → 回退 LLM', () => {
  assert.equal(parseSkeletonPlan('设计一块 5x3mm 的小板'), null);
});
