import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ARRANGE_MODES,
  GAP_X,
  GAP_Y,
  arrange,
  defaultPitches,
  perRowOf,
  type ArrangeItem,
} from './layoutArrange';

const rect = (w: number, h: number): ArrangeItem => ({ width: w, height: h });

test('缺省间距：列距 = 最大池宽 + GAP_X；行距 = 最大池高 + GAP_Y', () => {
  const { colPitch, rowPitch } = defaultPitches([rect(6000, 4000), rect(12000, 12000), rect(8000, 5000)]);
  assert.equal(colPitch, 12000 + GAP_X);
  assert.equal(rowPitch, 12000 + GAP_Y);
  assert.equal(GAP_X, 3000, '列距增量与 PFD 骨架池间管段同口径');
  assert.equal(GAP_Y, 6000);
});

test('单排：等距排布（与 PFD 骨架同构），y 恒为 0', () => {
  const pts = arrange([rect(6000, 4000), rect(6000, 4000), rect(6000, 4000)], { mode: 'single' });
  assert.deepEqual(pts, [
    { x: 0, y: 0 },
    { x: 9000, y: 0 },
    { x: 18000, y: 0 },
  ]);
});

test('两排蛇形：首排左→右、次排右→左；跨排连线因此同 x 竖向', () => {
  const items = [rect(6000, 4000), rect(6000, 4000), rect(6000, 4000), rect(6000, 4000), rect(6000, 4000)];
  const pts = arrange(items, { mode: 'double' });
  // perRow = 3；首排 x = 0 / 9000 / 18000（y=0），次排 x = 18000 / 9000（y=-10000）
  assert.equal(perRowOf(5), 3);
  assert.deepEqual(pts, [
    { x: 0, y: 0 },
    { x: 9000, y: 0 },
    { x: 18000, y: 0 },
    { x: 18000, y: -10000 },
    { x: 9000, y: -10000 },
  ]);
  // 跨排那一对（末位首排 ↔ 首位次排）同 x —— 主导轴法给出竖向边到边，不穿池
  assert.equal(pts[2].x, pts[3].x);
});

test('两排蛇形：n=2 / n=3 时每排 ⌈n/2⌉ 个，次排最左留空位（不补位、不猜）', () => {
  assert.equal(perRowOf(2), 1);
  assert.equal(perRowOf(3), 2);
  const two = arrange([rect(6000, 4000), rect(6000, 4000)], { mode: 'double' });
  assert.deepEqual(two, [
    { x: 0, y: 0 },
    { x: 0, y: -10000 },
  ]);
  const three = arrange([rect(6000, 4000), rect(6000, 4000), rect(6000, 4000)], { mode: 'double' });
  assert.deepEqual(three, [
    { x: 0, y: 0 },
    { x: 9000, y: 0 },
    { x: 9000, y: -10000 },
  ]);
});

test('显式行距/列距覆盖生效；非正或非有限值回退缺省（不猜）', () => {
  const items = [rect(6000, 4000), rect(6000, 4000)];
  const over = arrange(items, { mode: 'single', colPitch: 20000 });
  assert.deepEqual(over, [
    { x: 0, y: 0 },
    { x: 20000, y: 0 },
  ]);

  for (const bad of [0, -5000, Number.NaN, Number.POSITIVE_INFINITY]) {
    const fallback = arrange(items, { mode: 'single', colPitch: bad as number });
    assert.deepEqual(fallback, [
      { x: 0, y: 0 },
      { x: 9000, y: 0 },
    ], `非法列距 ${bad} 必须回退缺省`);
  }

  const rowOver = arrange(items, { mode: 'double', rowPitch: 30000 });
  assert.equal(rowOver[1].y, -30000);
});

test('未登记的排布形态抛错（调用方转 fail-closed miss，不静默降级）', () => {
  assert.deepEqual([...ARRANGE_MODES], ['single', 'double']);
  assert.throws(() => arrange([rect(6000, 4000)], { mode: 'ring' as never }), /未登记的排布形态/);
});
