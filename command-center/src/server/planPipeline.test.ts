import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPlanJsonSchema,
  buildSystemInstruction,
  sanitizeCurrentSteps,
  sanitizeModuleParams,
  sanitizeSteps,
} from './planPipeline';
import { INITIAL_CAD_MODULES, STANDARD_LAYERS } from '../core/cadCatalog';

/** 提示词里"模块 id 形状"的 token（全大写 + 下划线） */
function idShapedTokens(text: string): string[] {
  return Array.from(new Set(text.match(/[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+/g) ?? []));
}

test('兜底提示词回环保域：出现的模块 id 全在当前目录内', () => {
  const instruction = buildSystemInstruction(INITIAL_CAD_MODULES, { hasPlate: false });
  const moduleIds = new Set<string>(INITIAL_CAD_MODULES.map((m) => m.id));
  const layers = new Set<string>(STANDARD_LAYERS);
  for (const token of idShapedTokens(instruction)) {
    assert.ok(
      moduleIds.has(token) || layers.has(token),
      `提示词出现目录外 token：${token}`
    );
  }
  // 机械域残留（已删模块/图层）逐个点名
  for (const gone of [
    'DRAW_BASE_PLATE',
    'ARRAY_MOUNTING_HOLES',
    'ADD_CORNER_FILLET',
    'ARRAY_PCD_HOLES',
    'CUT_RECT_POCKET',
    'CUT_COUNTERBORE',
    'CAD_OUTLINE',
    'CAD_HOLES',
    'CAD_SLOTS',
  ]) {
    assert.ok(!instruction.includes(gone), `提示词仍提到已删模块/图层：${gone}`);
  }
});

test('兜底提示词出现的 CAD_* 全在标准图层内，且每个标准图层都被点名', () => {
  const instruction = buildSystemInstruction(INITIAL_CAD_MODULES, { hasPlate: false });
  const layers = new Set<string>(STANDARD_LAYERS);
  const mentioned = Array.from(
    new Set(instruction.match(/CAD_[A-Z0-9]+(?:_[A-Z0-9]+)*/g) ?? [])
  );
  assert.ok(mentioned.length > 0);
  for (const layer of mentioned) {
    assert.ok(layers.has(layer), `提示词出现非标准图层：${layer}`);
  }
  for (const layer of STANDARD_LAYERS) {
    assert.ok(instruction.includes(layer), `提示词漏了标准图层：${layer}`);
  }
});

test('兜底提示词交代环保域口径：构筑物序列、标高单位 m、复合产出', () => {
  const instruction = buildSystemInstruction(INITIAL_CAD_MODULES, { hasPlate: false });
  assert.match(instruction, /上游 → 下游/);
  assert.match(instruction, /标高数值单位是米（m）/);
  assert.match(instruction, /池体框 \+ 居中名称文本/);
  assert.match(instruction, /▽ 标高符号 \+ 标高线 \+ EL 数值文本/);
  assert.match(instruction, /不要输出 CREATE_LAYER 步骤/);
});

test('兜底提示词按图纸是否已有构筑物给出不同前置约束', () => {
  const empty = buildSystemInstruction(INITIAL_CAD_MODULES, { hasPlate: false });
  const withTank = buildSystemInstruction(INITIAL_CAD_MODULES, { hasPlate: true });
  assert.match(empty, /尚无构筑物/);
  assert.match(withTank, /已有构筑物池体框/);
  assert.notEqual(empty, withTank);
});

test('JSON Schema 由目录推导：moduleId 枚举、参数类型、禁止额外字段', () => {
  const schema = buildPlanJsonSchema(INITIAL_CAD_MODULES) as {
    properties: { steps: { items: { properties: Record<string, unknown>; required: string[] } } };
    required: string[];
  };
  const item = schema.properties.steps.items;
  assert.deepEqual(
    (item.properties.moduleId as { enum: string[] }).enum,
    INITIAL_CAD_MODULES.map((m) => m.id)
  );
  assert.deepEqual(item.required, ['moduleId', 'rationale', 'params']);
  const params = item.properties.params as {
    properties: Record<string, { type: string }>;
    additionalProperties: boolean;
  };
  assert.equal(params.additionalProperties, false);
  assert.equal(params.properties.width.type, 'number');
  assert.equal(params.properties.layer.type, 'string');
  assert.equal(params.properties.axis.type, 'string');
  assert.deepEqual(schema.required, ['intentSummary', 'steps']);
});

test('sanitizeSteps 白名单消毒：丢弃目录外模块、类型归一、select 非法值回缺省', () => {
  const steps = sanitizeSteps(
    {
      intentSummary: 'x',
      steps: [
        { moduleId: 'DRAW_BASE_PLATE', rationale: '已删模块', params: {} },
        {
          moduleId: 'DRAW_PROCESS_TANK',
          rationale: '',
          params: { width: '8000', height: 4000, label: '  ', layer: 'CAD_TANK', bogus: 1 },
        },
        {
          moduleId: 'ADD_LINEAR_DIMENSION',
          rationale: '标注',
          params: { axis: 'diagonal', offset: 'abc' },
        },
      ],
    },
    INITIAL_CAD_MODULES
  );
  assert.equal(steps.length, 2);
  assert.equal(steps[0].moduleId, 'DRAW_PROCESS_TANK');
  assert.equal(steps[0].rationale, 'AI 推荐操作模块');
  assert.equal(steps[0].params.width, 8000);
  assert.equal(steps[0].params.label, '调节池'); // 空串回缺省
  assert.ok(!('bogus' in steps[0].params)); // 目录外参数不进计划
  assert.equal(steps[1].params.axis, 'horizontal'); // 非法 select 回缺省
  assert.equal(steps[1].params.offset, 1000); // 非数值回缺省
  assert.equal(sanitizeSteps({ steps: [] }, INITIAL_CAD_MODULES).length, 0);
});

test('sanitizeModuleParams 按目录补齐缺省参数（未给的键回 defaultValue）', () => {
  const out = sanitizeModuleParams(
    'DRAW_PROCESS_TANK',
    { width: 6000 },
    INITIAL_CAD_MODULES
  );
  assert.equal(out.width, 6000);
  assert.equal(out.height, 4000);
});

test('K2 编辑路径消毒：保留 stepId / enabled，并透传引擎级 snap（不丢高程语义）', () => {
  const steps = sanitizeSteps(
    {
      steps: [
        {
          stepId: 'step_9',
          moduleId: 'DRAW_PROCESS_LINE',
          rationale: '跌落线',
          enabled: false,
          params: { x1: 21000, y1: 4100, x2: 24000, y2: 3600, layer: 'CAD_PIPE', snap: 0 },
        },
        {
          moduleId: 'DRAW_PROCESS_TANK',
          rationale: '创建路径无 stepId',
          params: { width: 6000, height: 4000, label: '调节池' },
        },
      ],
    },
    INITIAL_CAD_MODULES
  );
  assert.equal(steps.length, 2);
  assert.equal(steps[0].stepId, 'step_9');
  assert.equal(steps[0].enabled, false);
  assert.equal(steps[0].params.snap, 0);
  assert.equal(steps[1].stepId, undefined);
  assert.equal(steps[1].enabled, true);
  assert.equal(steps[1].params.snap, undefined); // 没给就不补
});

test('K2 sanitizeCurrentSteps：白名单外的模块/参数丢弃，stepId 去重保序', () => {
  const out = sanitizeCurrentSteps([
    { stepId: 'a', moduleId: 'DRAW_PROCESS_TANK', rationale: '池', params: { width: 6000, bogus: 1 } },
    { stepId: 'a', moduleId: 'DRAW_PROCESS_LINE', rationale: '线', params: { x1: 0, y1: 0, x2: 3000, y2: 0 } },
    { stepId: 'b', moduleId: 'DRAW_BASE_PLATE', rationale: '已删模块', params: {} },
    { moduleId: 'ADD_ELEVATION_MARK', rationale: '标高', params: { value: 4.5, x: 0 } },
    'not-an-object',
    null,
  ]);
  assert.deepEqual(out.map((s) => s.stepId), ['a', 'a_2', 'cur_3']);
  assert.deepEqual(out.map((s) => s.moduleId), ['DRAW_PROCESS_TANK', 'DRAW_PROCESS_LINE', 'ADD_ELEVATION_MARK']);
  assert.ok(!('bogus' in out[0].params));
  assert.equal(out[0].params.width, 6000);
  assert.equal(out[2].params.value, 4.5);
  assert.equal(sanitizeCurrentSteps('nope').length, 0);
  assert.equal(sanitizeCurrentSteps(undefined).length, 0);
});
