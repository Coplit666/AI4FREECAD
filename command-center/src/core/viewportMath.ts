/**
 * viewportMath —— CAD 视口取景纯函数（M-K/K0-1）。
 *
 * 背景：旧视口的缩放域 0.4–6 是按机械件尺度（~200mm 基板）调的；工艺域池体 6000×4000、
 * PFD 序列全图 x 跨 6 万图形单位，0.4 下限把可视范围钳在 1700×1150——实体根本进不了视野，
 * 自动取景也恒被截断。本模块按"全图包络 → 适配缩放/平移 → 模数网格档位"三件纯函数
 * 把取景决策从组件里摘出来（可单测），组件只消费结果。
 *
 * 口径：可视世界宽 = 680/zoom、高 = 460/zoom（与 CadViewport 的 viewBox 同源）；
 * 适配 = 全图包络居中 + 8% 边距；网格主档取屏幕间距 ≥64px 的最小模数，次档 = 主/5。
 */

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface Fit {
  zoom: number;
  pan: { x: number; y: number };
}

export const ZOOM_MIN = 0.002;
export const ZOOM_MAX = 200;

/** 网格模数阶梯（图形单位）：主档按屏幕间距选档，次档 = 主/5。 */
const GRID_LADDER = [10, 50, 100, 500, 1000, 5000, 10000, 50000, 100000] as const;

/** 适配后可视世界宽高（CadViewport 的 viewBox 尺寸）。 */
const VIEW_W = 680;
const VIEW_H = 460;

function unionPoint(b: Bounds | null, x: number, y: number): Bounds {
  if (!b) return { minX: x, minY: y, maxX: x, maxY: y };
  return {
    minX: Math.min(b.minX, x),
    minY: Math.min(b.minY, y),
    maxX: Math.max(b.maxX, x),
    maxY: Math.max(b.maxY, y),
  };
}

function unionRect(b: Bounds | null, x: number, y: number, w: number, h: number): Bounds {
  return unionPoint(unionPoint(b, x, y), x + w, y + h);
}

/** 九类受控实体的全图包络并集；空图返回 null。文本/标注按可见足迹估算。 */
export function documentBounds(entities: import('./cadTypes').CadEntity[]): Bounds | null {
  let b: Bounds | null = null;
  for (const e of entities) {
    switch (e.kind) {
      case 'plate':
      case 'pocket':
        b = unionRect(b, e.x, e.y, e.width, e.height);
        break;
      case 'circle': {
        const r = e.diameter / 2;
        b = unionRect(b, e.cx - r, e.cy - r, e.diameter, e.diameter);
        break;
      }
      case 'slot': {
        const w = e.orientation === 'horizontal' ? e.length : e.width;
        const h = e.orientation === 'horizontal' ? e.width : e.length;
        b = unionRect(b, e.cx - w / 2, e.cy - h / 2, w, h);
        break;
      }
      case 'centerline':
      case 'line':
        b = unionPoint(unionPoint(b, e.x1, e.y1), e.x2, e.y2);
        break;
      case 'text': {
        // 文本足迹：宽按 CJK 估算（每字 ≈ 1 字高），高 = 字高
        const w = Math.max(e.content.length * e.height, e.height);
        b = unionRect(b, e.x, e.y, w, e.height);
        break;
      }
      case 'arrow': {
        // 尖端 (x,y)，底边在尖端反向 size 处
        if (e.direction === 'down') b = unionRect(b, e.x - e.size / 2, e.y, e.size, e.size);
        else if (e.direction === 'up') b = unionRect(b, e.x - e.size / 2, e.y - e.size, e.size, e.size);
        else if (e.direction === 'right') b = unionRect(b, e.x, e.y - e.size / 2, e.size, e.size);
        else b = unionRect(b, e.x - e.size, e.y - e.size / 2, e.size, e.size);
        break;
      }
      case 'dimension': {
        if (e.axis === 'horizontal') {
          b = unionPoint(unionPoint(b, e.x1, e.y1), e.x2, e.y2);
          b = unionPoint(b, (e.x1 + e.x2) / 2, e.y1 - e.offset);
        } else {
          b = unionPoint(unionPoint(b, e.x1, e.y1), e.x2, e.y2);
          b = unionPoint(b, e.x1 + e.offset, (e.y1 + e.y2) / 2);
        }
        break;
      }
    }
  }
  return b;
}

/** 全图适配：包络居中 + 边距（默认 8%），缩放钳入 [ZOOM_MIN, ZOOM_MAX]。 */
export function fitView(bounds: Bounds, margin = 0.08): Fit {
  const w = Math.max(bounds.maxX - bounds.minX, 1);
  const h = Math.max(bounds.maxY - bounds.minY, 1);
  const zoom = clamp(
    Math.min((VIEW_W * (1 - 2 * margin)) / w, (VIEW_H * (1 - 2 * margin)) / h)
  );
  // 可视中心 = (-pan.x, -pan.y)，平移让包络中心落在视口中心
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  // `+ 0` 把 -0 归一成 0（严格比较/序列化不再出现 "-0"）
  return { zoom, pan: { x: -cx + 0, y: -cy + 0 } };
}

export function clampZoom(z: number): number {
  return clamp(z);
}

function clamp(z: number): number {
  if (!Number.isFinite(z)) return 1.8;
  return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z));
}

/** 网格档位：主档 = 阶梯中屏幕间距 ≥64px 的最小模数；次档 = 主/5。 */
export function gridPitch(zoom: number): { pitch: number; minor: number } {
  const z = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  for (const p of GRID_LADDER) {
    if (p * z >= 64) return { pitch: p, minor: p / 5 };
  }
  const top = GRID_LADDER[GRID_LADDER.length - 1];
  return { pitch: top, minor: top / 5 };
}
