/**
 * entityDescribe —— 实体人话摘要的唯一真源（M-K/K0-5）。
 *
 * 背景：改图单与视口检查器各写了一份 switch，且措辞停在机械域——CAD_TANK 上的
 * 池体框被念成"矩形基板 … 倒圆 R0 mm"，标高 ▽ 被念成"三角箭头"。本模块按
 * **图层即语义**（M-J 同款口径：装载侧本来就按图层收线）给出领域化描述；
 * 机械资产（CAD_OUTLINE/CAD_HOLES/CAD_SLOTS 等装载兼容层）保留原措辞。
 * changeSheet.entitySummary 与 CadViewport.formatEntitySummary 共用本函数。
 */

import { CadEntity } from './cadTypes';

const DIR_CN: Record<string, string> = { up: '上', down: '下', left: '左', right: '右' };

export function describeEntity(e: CadEntity): string {
  switch (e.kind) {
    case 'plate':
      if (e.layer === 'CAD_TANK') {
        return `构筑物池体框 ${e.width}×${e.height} 图形单位 @ 池心 (${e.x + e.width / 2}, ${e.y + e.height / 2})`;
      }
      if (e.layer === 'CAD_SITE') {
        return `用地边界 ${e.width}×${e.height} 图形单位 @ 中心 (${e.x + e.width / 2}, ${e.y + e.height / 2})`;
      }
      if (e.layer === 'CAD_ROAD') {
        return `道路 ${e.width}×${e.height} 图形单位 @ 中心 (${e.x + e.width / 2}, ${e.y + e.height / 2})`;
      }
      return `矩形基板 ${e.width}×${e.height} mm · 倒圆 R${e.cornerRadius} mm`;
    case 'circle': {
      if (e.layer === 'CAD_TANK') {
        return `圆池 Ø${e.diameter} 图形单位 @ (${e.cx}, ${e.cy})`;
      }
      if (e.layer === 'CAD_DIM') {
        return `方位标外圈 Ø${e.diameter} 图形单位 @ (${e.cx}, ${e.cy})`;
      }
      const roleLabel =
        e.role === 'center_bore'
          ? '主轴定位孔'
          : e.role === 'counterbore_face'
            ? '沉头孔(沉头面)'
            : e.role === 'counterbore_pilot'
              ? '沉头孔(通孔)'
              : e.role === 'tank'
                ? '圆池'
                : e.role === 'imported'
                  ? '圆'
                  : '安装孔';
      return `${roleLabel} Ø${e.diameter} mm @ (${e.cx}, ${e.cy})`;
    }
    case 'slot':
      return `腰形槽 ${e.length}×${e.width} mm（${e.orientation === 'horizontal' ? '水平' : '垂直'}）@ (${e.cx}, ${e.cy})`;
    case 'pocket':
      return `矩形口袋腔 ${e.width}×${e.height} mm @ 中心 (${e.x + e.width / 2}, ${e.y + e.height / 2})`;
    case 'centerline':
      return `基准中心线 (${e.x1}, ${e.y1}) → (${e.x2}, ${e.y2})`;
    case 'line':
      if (e.layer === 'CAD_ELEV') return `标高线 (${e.x1}, ${e.y1}) → (${e.x2}, ${e.y2})`;
      return `管线段 (${e.x1}, ${e.y1}) → (${e.x2}, ${e.y2})`;
    case 'text':
      return `文本 "${e.content}" @ (${e.x}, ${e.y})`;
    case 'arrow':
      if (e.layer === 'CAD_ELEV') {
        return `标高符号 ▽ @ (${e.x}, ${e.y})`;
      }
      if (e.layer === 'CAD_DIM') {
        return `方位标指北三角 ${e.size} 图形单位 朝${DIR_CN[e.direction] ?? e.direction} @ (${e.x}, ${e.y})`;
      }
      return `${e.layer === 'CAD_PIPE' ? '流向箭头' : '三角箭头'} ${e.size} 图形单位 朝${DIR_CN[e.direction] ?? e.direction} @ (${e.x}, ${e.y})`;
    case 'dimension':
      return `外廓标注 ${e.label}（${e.axis === 'horizontal' ? '水平' : '垂直'}）`;
  }
}
