import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Bounds,
  ZOOM_MAX,
  ZOOM_MIN,
  clampZoom,
  documentBounds,
  fitView,
  gridPitch,
} from './viewportMath';
import { CAD_PRESETS, INITIAL_DETERMINISTIC_RULES } from './cadCatalog';
import { createInitialDocumentState, executeFullPlan } from './deterministicEngine';
import { CadEntity, PlanStep } from './cadTypes';

const base = { id: 'e', layer: 'CAD_TANK', sourceStepId: 's1' };

/** 九类受控实体各一件，包络并集 = [-500,-500] → [2050, 2000] */
const NINE_KINDS: CadEntity[] = [
  { ...base, kind: 'plate', x: 0, y: 0, width: 100, height: 50, cornerRadius: 0 },
  { ...base, kind: 'circle', cx: 200, cy: 100, diameter: 40, role: 'mounting_hole' },
  { ...base, kind: 'slot', cx: 300, cy: 0, length: 60, width: 20, orientation: 'horizontal' },
  { ...base, kind: 'pocket', x: -100, y: -100, width: 50, height: 50 },
  { ...base, kind: 'centerline', x1: -500, y1: -500, x2: -400, y2: -400 },
  { ...base, kind: 'line', x1: 1000, y1: 500, x2: 1200, y2: 600 },
  { ...base, kind: 'text', x: 0, y: 900, height: 100, content: 'ABCD' },
  { ...base, kind: 'arrow', x: 2000, y: 0, size: 100, direction: 'down' },
  { ...base, kind: 'dimension', axis: 'horizontal', x1: 0, y1: 2000, x2: 100, y2: 2000, offset: 500, label: '100 mm' },
];

test('documentBounds 覆盖九类实体并取并集；空图返回 null', () => {
  assert.equal(documentBounds([]), null);
  assert.deepEqual(documentBounds(NINE_KINDS), {
    minX: -500,
    minY: -500,
    maxX: 2050,
    maxY: 2000,
  });
});

test('documentBounds 逐类包络：九类实体各自的可见足迹', () => {
  const cases: Array<[CadEntity, Bounds]> = [
    [NINE_KINDS[0], { minX: 0, minY: 0, maxX: 100, maxY: 50 }], // plate
    [NINE_KINDS[1], { minX: 180, minY: 80, maxX: 220, maxY: 120 }], // circle
    [NINE_KINDS[2], { minX: 270, minY: -10, maxX: 330, maxY: 10 }], // slot
    [NINE_KINDS[3], { minX: -100, minY: -100, maxX: -50, maxY: -50 }], // pocket
    [NINE_KINDS[4], { minX: -500, minY: -500, maxX: -400, maxY: -400 }], // centerline
    [NINE_KINDS[5], { minX: 1000, minY: 500, maxX: 1200, maxY: 600 }], // line
    [NINE_KINDS[6], { minX: 0, minY: 900, maxX: 400, maxY: 1000 }], // text（4 字 × 100 字高）
    [NINE_KINDS[7], { minX: 1950, minY: 0, maxX: 2050, maxY: 100 }], // arrow down
    [NINE_KINDS[8], { minX: 0, minY: 1500, maxX: 100, maxY: 2000 }], // dimension horizontal
  ];
  for (const [entity, expected] of cases) {
    assert.deepEqual(documentBounds([entity]), expected, `${entity.kind} 包络不符`);
  }
});

test('documentBounds 箭头四向与垂直标注的足迹', () => {
  const arrow = (direction: 'up' | 'down' | 'left' | 'right'): CadEntity => ({
    ...base,
    kind: 'arrow',
    x: 0,
    y: 0,
    size: 100,
    direction,
  });
  assert.deepEqual(documentBounds([arrow('up')]), { minX: -50, minY: -100, maxX: 50, maxY: 0 });
  assert.deepEqual(documentBounds([arrow('down')]), { minX: -50, minY: 0, maxX: 50, maxY: 100 });
  assert.deepEqual(documentBounds([arrow('right')]), { minX: 0, minY: -50, maxX: 100, maxY: 50 });
  assert.deepEqual(documentBounds([arrow('left')]), { minX: -100, minY: -50, maxX: 0, maxY: 50 });

  const vDim: CadEntity = {
    ...base,
    kind: 'dimension',
    axis: 'vertical',
    x1: 3000,
    y1: -2000,
    x2: 3000,
    y2: 2000,
    offset: 1000,
    label: '4000 mm',
  };
  assert.deepEqual(documentBounds([vDim]), { minX: 3000, minY: -2000, maxX: 4000, maxY: 2000 });
});

test('fitView 把包络中心放到视口中心并钳入缩放域', () => {
  const fit = fitView({ minX: -3000, minY: -2000, maxX: 3000, maxY: 2000 });
  assert.equal(fit.pan.x, 0);
  assert.equal(fit.pan.y, 0);
  assert.ok(fit.zoom > 0.09 && fit.zoom < 0.1, `单池适配缩放 ${fit.zoom}`);
  // 偏心包络：平移 = -包络中心
  assert.deepEqual(fitView({ minX: 1000, minY: 2000, maxX: 5000, maxY: 4000 }).pan, {
    x: -3000,
    y: -3000,
  });
  // 超大图被钳到下限，超小图被钳到上限
  assert.equal(fitView({ minX: 0, minY: 0, maxX: 1e9, maxY: 1e9 }).zoom, ZOOM_MIN);
  assert.equal(fitView({ minX: 0, minY: 0, maxX: 0.001, maxY: 0.001 }).zoom, ZOOM_MAX);
  // 非有限输入回退缺省
  assert.equal(clampZoom(Number.NaN), 1.8);
  assert.equal(clampZoom(0), ZOOM_MIN);
  assert.equal(clampZoom(1e6), ZOOM_MAX);
});

test('PFD 预设全图适配缩放落在工艺域尺度（0.008–0.014）', () => {
  const preset = CAD_PRESETS.find((p) => p.id === 'chemical-wastewater-pfd');
  assert.ok(preset);
  const steps: PlanStep[] = preset.steps.map((s, idx) => ({
    ...s,
    stepId: `step_${idx + 1}`,
    status: 'pending',
  }));
  const exec = executeFullPlan(createInitialDocumentState(), steps, INITIAL_DETERMINISTIC_RULES);
  assert.equal(exec.blockedStepId, null);
  const bounds = documentBounds(exec.nextDoc.entities)!;
  // 7 池等距排布：x 跨 -3000 → 57000（6 万图形单位），旧视口 0.4 下限根本放不下
  assert.equal(bounds.minX, -3000);
  assert.equal(bounds.maxX, 57000);
  const fit = fitView(bounds);
  assert.ok(fit.zoom >= 0.008 && fit.zoom <= 0.014, `PFD 适配缩放 ${fit.zoom}`);
  assert.equal(fit.pan.x, -27000);
});

test('gridPitch 主档取屏幕间距 ≥64px 的最小模数，次档 = 主/5', () => {
  assert.deepEqual(gridPitch(1), { pitch: 100, minor: 20 });
  assert.deepEqual(gridPitch(200), { pitch: 10, minor: 2 });
  assert.deepEqual(gridPitch(0.01), { pitch: 10000, minor: 2000 });
  assert.deepEqual(gridPitch(ZOOM_MIN), { pitch: 50000, minor: 10000 });
  // 非法缩放按 1 处理，不抛错
  assert.deepEqual(gridPitch(Number.NaN), { pitch: 100, minor: 20 });
  assert.deepEqual(gridPitch(-3), { pitch: 100, minor: 20 });
});
