/* 演示构建共用件：Python 桥接、SVG 实体渲染、模板注入。
 *
 * 两个演示构建脚本（长版全链路 / 短版工艺单元主项）共用同一套渲染与注入口径，
 * 避免"同一实体两种画法"这种漂移。几何渲染放在构建期而不是演示页 JS：
 * 演示页的静态 DOM 必须本身就是终态，脚本被禁用或抛错时观众仍然看到完整结果。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import type { CadEntity, PlanStep } from '../src/core/cadTypes';
import { INITIAL_CAD_MODULES } from '../src/core/cadCatalog';

/** 模块内断言（不带 asserts 签名：跨模块导入的断言函数在 TS 里不做窄化，调用方需就地声明） */
function assert(cond: unknown, msg: string): void {
  if (!cond) {
    console.error(`构建中止：${msg}`);
    process.exit(1);
  }
}

/** Python 解释器：CC_PYTHON 显式指定 > 工作区 .venv（与 server.ts 同口径）。 */
export function resolvePython(workspaceRoot: string): string {
  const override = process.env.CC_PYTHON?.trim();
  if (override) return override;
  const winPy = path.resolve(workspaceRoot, '..', '.venv', 'Scripts', 'python.exe');
  if (fs.existsSync(winPy)) return winPy;
  const nixPy = path.resolve(workspaceRoot, '..', '.venv', 'bin', 'python');
  if (fs.existsSync(nixPy)) return nixPy;
  throw new Error('未找到 Python 解释器（工作区 .venv），无法实跑 ir2dxf / dxf2ir');
}

export function runBridge(
  python: string,
  moduleArgs: string[]
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(python, ['-I', '-m', ...moduleArgs], { windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c: Buffer) => (stdout += c.toString('utf8')));
    child.stderr.on('data', (c: Buffer) => (stderr += c.toString('utf8')));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

export function esc(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function moduleName(id: string): string {
  return INITIAL_CAD_MODULES.find((m) => m.id === id)?.name ?? id;
}

/** 步骤卡片右侧的一行参数摘要（给人看的，不是给机器的）。 */
export function metaOf(step: PlanStep): string {
  const p = step.params;
  switch (step.moduleId) {
    case 'DRAW_PROCESS_TANK':
      return `${p.label ?? ''} · ${p.width}×${p.height}`;
    case 'DRAW_ROUND_TANK':
      return `${p.label ?? ''} · Ø${p.diameter}`;
    case 'DRAW_PROCESS_LINE':
      return `(${p.x1},${p.y1}) → (${p.x2},${p.y2})`;
    case 'ADD_TEXT_NOTE':
      return `"${p.content ?? ''}"`;
    case 'ADD_ELEVATION_MARK':
      return `EL+${p.value}`;
    case 'ADD_CENTERLINES':
      return String(p.target ?? '最新基准构筑物');
    case 'ADD_LINEAR_DIMENSION':
      return `${p.target ?? '最新基准构筑物'} · ${p.axis ?? ''}`;
    case 'CREATE_LAYER':
      return String(p.layerName ?? '');
    default:
      return '';
  }
}

/** 镜像 CadViewport 的九类实体画法（SVG Y 轴由外层 scale(1,-1) 翻转）。 */
export function renderEntities(
  entities: CadEntity[],
  layerColors: Map<string, string>,
  scale: number,
  minTextPx: number
): string {
  const nonScaling = 'vector-effect="non-scaling-stroke"';
  return entities
    .map((e, i) => {
      const color = layerColors.get(e.layer) ?? '#F8FAFC';
      const head = `class="ent" data-i="${i}"`;
      switch (e.kind) {
        case 'plate':
          return `<rect ${head} x="${e.x}" y="${e.y}" width="${e.width}" height="${e.height}" rx="${e.cornerRadius}" ry="${e.cornerRadius}" fill="#0F172A" fill-opacity="0.45" stroke="${color}" stroke-width="1.2" ${nonScaling}/>`;
        case 'pocket':
          return `<rect ${head} x="${e.x}" y="${e.y}" width="${e.width}" height="${e.height}" fill="${color}" fill-opacity="0.25" stroke="${color}" stroke-width="1.1" stroke-dasharray="4 2" ${nonScaling}/>`;
        case 'circle': {
          const r = e.diameter / 2;
          const isTank = e.layer === 'CAD_TANK';
          return `<g ${head}><circle cx="${e.cx}" cy="${e.cy}" r="${r}" fill="${isTank ? '#0F172A' : '#020617'}" fill-opacity="${isTank ? '0.45' : '0.85'}" stroke="${color}" stroke-width="1.1" ${nonScaling}/></g>`;
        }
        case 'slot': {
          const w = e.orientation === 'horizontal' ? e.length : e.width;
          const h = e.orientation === 'horizontal' ? e.width : e.length;
          const r = Math.min(w, h) / 2;
          return `<rect ${head} x="${e.cx - w / 2}" y="${e.cy - h / 2}" width="${w}" height="${h}" rx="${r}" ry="${r}" fill="#020617" fill-opacity="0.85" stroke="${color}" stroke-width="1.1" ${nonScaling}/>`;
        }
        case 'centerline':
          return `<line ${head} x1="${e.x1}" y1="${e.y1}" x2="${e.x2}" y2="${e.y2}" stroke="${color}" stroke-width="0.7" stroke-dasharray="7 2.5 1.8 2.5" ${nonScaling}/>`;
        case 'line':
          return `<line ${head} x1="${e.x1}" y1="${e.y1}" x2="${e.x2}" y2="${e.y2}" stroke="${color}" stroke-width="1.0" ${nonScaling}/>`;
        case 'arrow': {
          const s = e.size;
          const half = s / 2;
          const p1 =
            e.direction === 'down'
              ? `${e.x - half},${e.y + s}`
              : e.direction === 'up'
              ? `${e.x - half},${e.y - s}`
              : e.direction === 'right'
              ? `${e.x - s},${e.y - half}`
              : `${e.x + s},${e.y - half}`;
          const p2 =
            e.direction === 'down'
              ? `${e.x + half},${e.y + s}`
              : e.direction === 'up'
              ? `${e.x + half},${e.y - s}`
              : e.direction === 'right'
              ? `${e.x - s},${e.y + half}`
              : `${e.x + s},${e.y + half}`;
          return `<polygon ${head} points="${e.x},${e.y} ${p1} ${p2}" fill="${color}" fill-opacity="0.9" stroke="${color}" stroke-width="0.6" ${nonScaling}/>`;
        }
        case 'text': {
          const fontSize = Math.max(e.height * 0.35, minTextPx / scale);
          return `<g ${head}><text x="${e.x}" y="${-e.y - e.height / 3}" transform="scale(1,-1)" fill="${color}" font-size="${fontSize.toFixed(1)}" font-family="JetBrains Mono, Consolas, monospace">${esc(e.content)}</text></g>`;
        }
        case 'dimension': {
          const dimFont = (minTextPx / scale).toFixed(1);
          if (e.axis === 'horizontal') {
            const dimY = e.y1 - e.offset;
            const midX = (e.x1 + e.x2) / 2;
            return `<g ${head}><line x1="${e.x1}" y1="${e.y1 - 2}" x2="${e.x1}" y2="${dimY - 3}" stroke="${color}" stroke-width="0.6" ${nonScaling}/><line x1="${e.x2}" y1="${e.y2 - 2}" x2="${e.x2}" y2="${dimY - 3}" stroke="${color}" stroke-width="0.6" ${nonScaling}/><line x1="${e.x1}" y1="${dimY}" x2="${e.x2}" y2="${dimY}" stroke="${color}" stroke-width="0.9" ${nonScaling}/><text x="${midX}" y="${-dimY + 9}" transform="scale(1,-1)" fill="${color}" font-size="${dimFont}" text-anchor="middle" font-family="JetBrains Mono, Consolas, monospace">${esc(e.label)}</text></g>`;
          }
          const dimX = e.x1 + e.offset;
          const midY = (e.y1 + e.y2) / 2;
          return `<g ${head}><line x1="${e.x1 + 2}" y1="${e.y1}" x2="${dimX + 3}" y2="${e.y1}" stroke="${color}" stroke-width="0.6" ${nonScaling}/><line x1="${e.x2 + 2}" y1="${e.y2}" x2="${dimX + 3}" y2="${e.y2}" stroke="${color}" stroke-width="0.6" ${nonScaling}/><line x1="${dimX}" y1="${e.y1}" x2="${dimX}" y2="${e.y2}" stroke="${color}" stroke-width="0.9" ${nonScaling}/><text x="${dimX + 5}" y="${-midY + 3}" transform="scale(1,-1)" fill="${color}" font-size="${dimFont}" font-family="JetBrains Mono, Consolas, monospace">${esc(e.label)}</text></g>`;
        }
      }
    })
    .join('\n');
}

/** {{a.b.c|mod}} → 数据里的真实值（mod: esc / short8 / short12 / short16）。 */
export function injectTokens(html: string, data: Record<string, unknown>): string {
  const resolveToken = (token: string): string => {
    const [pathKey, mod] = token.split('|');
    let v: unknown = data;
    for (const k of pathKey.split('.')) {
      v = (v as Record<string, unknown> | undefined)?.[k];
    }
    assert(v !== undefined && v !== null, `模板占位符 {{${token}}} 在数据里不存在`);
    let s = typeof v === 'string' ? v : String(v);
    if (mod === 'esc') s = esc(s);
    else if (mod === 'short8') s = s.slice(0, 8);
    else if (mod === 'short12') s = s.slice(0, 12);
    else if (mod === 'short16') s = s.slice(0, 16);
    else if (mod) assert(false, `未知占位符修饰符 ${mod}`);
    return s;
  };
  return html.replace(/\{\{([a-zA-Z0-9_.|]+)\}\}/g, (_m, token: string) =>
    resolveToken(token)
  );
}

/** 占位符 → 内容（同一占位符可出现多次，全部替换）。 */
export function injectMarkers(
  html: string,
  markers: Array<[marker: string, value: string]>
): string {
  let out = html;
  for (const [marker, value] of markers) {
    assert(out.includes(marker), `模板缺少占位符 ${marker}`);
    out = out.replaceAll(marker, () => value);
  }
  return out;
}
