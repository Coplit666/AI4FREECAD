import React, { useEffect, useMemo, useState } from 'react';
import { Eye, EyeOff, Grid, Maximize2, ZoomIn, ZoomOut } from 'lucide-react';
import { CadDocumentState, CadEntity } from '../core/cadTypes';

interface CadViewportProps {
  doc: CadDocumentState;
  onToggleLayer: (layerName: string) => void;
}

export const CadViewport: React.FC<CadViewportProps> = ({ doc, onToggleLayer }) => {
  const [zoom, setZoom] = useState<number>(1.8);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [showGrid, setShowGrid] = useState<boolean>(true);
  const [selectedEntityId, setSelectedEntityId] = useState<string | null>(null);
  const [cursorCoord, setCursorCoord] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [dragStart, setDragStart] = useState<{ x: number; y: number }>({ x: 0, y: 0 });

  const plateKey = useMemo(() => {
    const plate = doc.entities.find((e) => e.kind === 'plate');
    return plate && plate.kind === 'plate' ? `${plate.width}x${plate.height}` : 'none';
  }, [doc.entities]);

  useEffect(() => {
    const plate = doc.entities.find((e) => e.kind === 'plate');
    if (plate && plate.kind === 'plate') {
      const targetScale = Math.min(540 / (plate.width + 100), 360 / (plate.height + 100));
      setZoom(Math.max(0.4, Math.min(4, Number(targetScale.toFixed(2)))));
      setPan({ x: 0, y: 0 });
    }
  }, [plateKey]);

  const visibleLayerSet = useMemo(() => {
    const set = new Set<string>();
    for (const l of doc.layers) {
      if (l.visible) set.add(l.name);
    }
    return set;
  }, [doc.layers]);

  const layerColorMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const l of doc.layers) {
      map.set(l.name, l.color);
    }
    return map;
  }, [doc.layers]);

  const visibleEntities = useMemo(
    () => doc.entities.filter((e) => visibleLayerSet.has(e.layer)),
    [doc.entities, visibleLayerSet]
  );

  const selectedEntity: CadEntity | undefined = useMemo(
    () => doc.entities.find((e) => e.id === selectedEntityId),
    [doc.entities, selectedEntityId]
  );

  const viewWidth = 680 / zoom;
  const viewHeight = 460 / zoom;
  const viewBox = `${-viewWidth / 2 - pan.x} ${-viewHeight / 2 - pan.y} ${viewWidth} ${viewHeight}`;

  const handleFitView = () => {
    const plate = doc.entities.find((e) => e.kind === 'plate');
    if (plate && plate.kind === 'plate') {
      const targetScale = Math.min(540 / (plate.width + 100), 360 / (plate.height + 100));
      setZoom(Math.max(0.4, Math.min(4, Number(targetScale.toFixed(2)))));
    } else {
      setZoom(1.8);
    }
    setPan({ x: 0, y: 0 });
  };

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width;
    const ny = (e.clientY - rect.top) / rect.height;
    const wx = -viewWidth / 2 - pan.x + nx * viewWidth;
    const wy = -(-viewHeight / 2 - pan.y + ny * viewHeight);
    setCursorCoord({ x: Math.round(wx), y: Math.round(wy) });

    if (isDragging) {
      const dx = ((e.clientX - dragStart.x) / rect.width) * viewWidth;
      const dy = ((e.clientY - dragStart.y) / rect.height) * viewHeight;
      setPan((prev) => ({ x: prev.x + dx, y: prev.y + dy }));
      setDragStart({ x: e.clientX, y: e.clientY });
    }
  };

  const formatEntitySummary = (entity: CadEntity): string => {
    switch (entity.kind) {
      case 'plate':
        return `矩形基板 ${entity.width}×${entity.height} mm · 倒圆 R${entity.cornerRadius} mm`;
      case 'circle': {
        const roleLabel =
          entity.role === 'center_bore'
            ? '主轴定位孔'
            : entity.role === 'counterbore_face'
              ? '沉头孔(沉头面)'
              : entity.role === 'counterbore_pilot'
                ? '沉头孔(通孔)'
                : '安装孔';
        return `${roleLabel} Ø${entity.diameter} mm @ (${entity.cx}, ${entity.cy})`;
      }
      case 'slot':
        return `腰形槽 ${entity.length}×${entity.width} mm (${entity.orientation === 'horizontal' ? '水平' : '垂直'}) @ (${entity.cx}, ${entity.cy})`;
      case 'pocket':
        return `矩形口袋腔 ${entity.width}×${entity.height} mm @ 中心 (${entity.x + entity.width / 2}, ${entity.y + entity.height / 2})`;
      case 'centerline':
        return `基准中心线 (${entity.x1}, ${entity.y1}) → (${entity.x2}, ${entity.y2})`;
      case 'line':
        return `管线段 (${entity.x1}, ${entity.y1}) → (${entity.x2}, ${entity.y2})`;
      case 'text':
        return `文本 "${entity.content}" @ (${entity.x}, ${entity.y})`;
      case 'arrow':
        return `三角箭头 ${entity.size} 图形单位 朝${entity.direction === 'up' ? '上' : entity.direction === 'down' ? '下' : entity.direction === 'left' ? '左' : '右'} @ (${entity.x}, ${entity.y})`;
      case 'dimension':
        return `外廓标注 ${entity.label} (${entity.axis === 'horizontal' ? '水平' : '垂直'})`;
    }
  };

  return (
    <section
      aria-label="CAD 几何预览视口"
      className="flex flex-col bg-white border border-slate-200 rounded-xl overflow-hidden"
    >
      {/* Viewport Toolbar */}
      <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 bg-white">
        <div className="flex items-center gap-3 min-w-0">
          <h2 className="font-display text-sm font-semibold text-slate-900 whitespace-nowrap">
            确定性 CAD 几何视口
          </h2>
          <span className="text-xs text-slate-500 tabular-nums whitespace-nowrap">
            实体 {doc.entities.length} 个 · 图层 {doc.layers.filter((l) => l.visible).length}/{doc.layers.length}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setShowGrid((prev) => !prev)}
            aria-pressed={showGrid}
            aria-label="切换工程网格"
            className={`px-2.5 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap inline-flex items-center gap-1.5 ${
              showGrid
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
            }`}
          >
            <Grid className="w-3.5 h-3.5" />
            网格
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(6, Number((z * 1.25).toFixed(2))))}
            aria-label="放大视口"
            className="p-1.5 text-slate-600 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.4, Number((z / 1.25).toFixed(2))))}
            aria-label="缩小视口"
            className="p-1.5 text-slate-600 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleFitView}
            aria-label="适配零件画幅"
            className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap inline-flex items-center gap-1.5"
          >
            <Maximize2 className="w-3.5 h-3.5" />
            适配
          </button>
        </div>
      </div>

      {/* Layer Visibility Strip */}
      <div className="px-4 py-2 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium text-slate-500 mr-1 whitespace-nowrap">图层控制</span>
        {doc.layers.map((layer) => (
          <button
            key={layer.name}
            type="button"
            onClick={() => onToggleLayer(layer.name)}
            aria-pressed={layer.visible}
            aria-label={`切换图层 ${layer.name} 可见性`}
            className={`px-2.5 py-1 text-xs font-mono rounded-md border inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
              layer.visible
                ? 'bg-white text-slate-800 border-slate-300'
                : 'bg-slate-100 text-slate-400 border-slate-200'
            }`}
          >
            {layer.visible ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
            <span>{layer.name}</span>
          </button>
        ))}
      </div>

      {/* Blueprint SVG Canvas */}
      <div className="relative bg-slate-950 h-[440px] w-full select-none">
        <svg
          data-testid="cad-svg-canvas"
          viewBox={viewBox}
          className={`w-full h-full ${isDragging ? 'cursor-grabbing' : 'cursor-crosshair'}`}
          onMouseDown={(e) => {
            setIsDragging(true);
            setDragStart({ x: e.clientX, y: e.clientY });
          }}
          onMouseMove={handleMouseMove}
          onMouseUp={() => setIsDragging(false)}
          onMouseLeave={() => setIsDragging(false)}
        >
          <defs>
            <pattern id="cad-grid-minor" width="10" height="10" patternUnits="userSpaceOnUse">
              <path d="M 10 0 L 0 0 0 10" fill="none" stroke="#1e293b" strokeWidth="0.4" />
            </pattern>
            <pattern id="cad-grid-major" width="50" height="50" patternUnits="userSpaceOnUse">
              <rect width="50" height="50" fill="url(#cad-grid-minor)" />
              <path d="M 50 0 L 0 0 0 50" fill="none" stroke="#334155" strokeWidth="0.7" />
            </pattern>
          </defs>

          {showGrid && (
            <rect x="-2000" y="-2000" width="4000" height="4000" fill="url(#cad-grid-major)" />
          )}

          {/* World Origin Crosshair (0, 0) */}
          <g stroke="#475569" strokeWidth="0.7">
            <line x1="-18" y1="0" x2="18" y2="0" />
            <line x1="0" y1="-18" x2="0" y2="18" />
            <circle cx="0" cy="0" r="2.5" fill="none" />
          </g>

          {/* Render CAD Geometry Entities (SVG Y inverted via scale(1, -1) for Cartesian CAD coords) */}
          <g transform="scale(1, -1)">
            {visibleEntities.map((entity) => {
              const color = layerColorMap.get(entity.layer) || '#F8FAFC';
              const isSelected = entity.id === selectedEntityId;
              const strokeColor = isSelected ? '#60A5FA' : color;

              if (entity.kind === 'plate') {
                return (
                  <rect
                    key={entity.id}
                    x={entity.x}
                    y={entity.y}
                    width={entity.width}
                    height={entity.height}
                    rx={entity.cornerRadius}
                    ry={entity.cornerRadius}
                    fill="#0F172A"
                    fillOpacity="0.45"
                    stroke={strokeColor}
                    strokeWidth={isSelected ? 1.8 : 1.2}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setSelectedEntityId(entity.id);
                    }}
                    className="cursor-pointer"
                  />
                );
              }

              if (entity.kind === 'circle') {
                const r = entity.diameter / 2;
                return (
                  <g
                    key={entity.id}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setSelectedEntityId(entity.id);
                    }}
                    className="cursor-pointer"
                  >
                    <circle
                      cx={entity.cx}
                      cy={entity.cy}
                      r={r}
                      fill="#020617"
                      fillOpacity="0.85"
                      stroke={strokeColor}
                      strokeWidth={isSelected ? 1.6 : 1.1}
                    />
                    <line
                      x1={entity.cx - r - 2}
                      y1={entity.cy}
                      x2={entity.cx + r + 2}
                      y2={entity.cy}
                      stroke={strokeColor}
                      strokeOpacity="0.45"
                      strokeWidth="0.5"
                    />
                    <line
                      x1={entity.cx}
                      y1={entity.cy - r - 2}
                      x2={entity.cx}
                      y2={entity.cy + r + 2}
                      stroke={strokeColor}
                      strokeOpacity="0.45"
                      strokeWidth="0.5"
                    />
                  </g>
                );
              }

              if (entity.kind === 'slot') {
                const w = entity.orientation === 'horizontal' ? entity.length : entity.width;
                const h = entity.orientation === 'horizontal' ? entity.width : entity.length;
                const r = Math.min(w, h) / 2;
                return (
                  <rect
                    key={entity.id}
                    x={entity.cx - w / 2}
                    y={entity.cy - h / 2}
                    width={w}
                    height={h}
                    rx={r}
                    ry={r}
                    fill="#020617"
                    fillOpacity="0.85"
                    stroke={strokeColor}
                    strokeWidth={isSelected ? 1.6 : 1.1}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setSelectedEntityId(entity.id);
                    }}
                    className="cursor-pointer"
                  />
                );
              }

              // 矩形口袋腔：锐角矩形 + 虚线描边 + 半透明填充（与基板实线区分减料语义）
              if (entity.kind === 'pocket') {
                return (
                  <rect
                    key={entity.id}
                    x={entity.x}
                    y={entity.y}
                    width={entity.width}
                    height={entity.height}
                    fill={strokeColor}
                    fillOpacity="0.25"
                    stroke={strokeColor}
                    strokeWidth={isSelected ? 1.6 : 1.1}
                    strokeDasharray="4 2"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setSelectedEntityId(entity.id);
                    }}
                    className="cursor-pointer"
                  />
                );
              }

              if (entity.kind === 'centerline') {
                return (
                  <line
                    key={entity.id}
                    x1={entity.x1}
                    y1={entity.y1}
                    x2={entity.x2}
                    y2={entity.y2}
                    stroke={strokeColor}
                    strokeWidth={isSelected ? 1.1 : 0.7}
                    strokeDasharray="7 2.5 1.8 2.5"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setSelectedEntityId(entity.id);
                    }}
                    className="cursor-pointer"
                  />
                );
              }

              // 通用直线段（管线）：实线、随层色（与 centerline 的点划线区分）
              if (entity.kind === 'line') {
                return (
                  <line
                    key={entity.id}
                    x1={entity.x1}
                    y1={entity.y1}
                    x2={entity.x2}
                    y2={entity.y2}
                    stroke={strokeColor}
                    strokeWidth={isSelected ? 1.6 : 1.0}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setSelectedEntityId(entity.id);
                    }}
                    className="cursor-pointer"
                  />
                );
              }

              // 实心三角箭头：SVG polygon（流向箭头/标高符号 ▽ 共用原语）
              if (entity.kind === 'arrow') {
                const s = entity.size;
                const half = s / 2;
                const tip = { x: entity.x, y: entity.y };
                let p1: { x: number; y: number };
                let p2: { x: number; y: number };
                if (entity.direction === 'down') {
                  p1 = { x: entity.x - half, y: entity.y + s };
                  p2 = { x: entity.x + half, y: entity.y + s };
                } else if (entity.direction === 'up') {
                  p1 = { x: entity.x - half, y: entity.y - s };
                  p2 = { x: entity.x + half, y: entity.y - s };
                } else if (entity.direction === 'right') {
                  p1 = { x: entity.x - s, y: entity.y - half };
                  p2 = { x: entity.x - s, y: entity.y + half };
                } else {
                  p1 = { x: entity.x + s, y: entity.y - half };
                  p2 = { x: entity.x + s, y: entity.y + half };
                }
                return (
                  <polygon
                    key={entity.id}
                    points={`${tip.x},${tip.y} ${p1.x},${p1.y} ${p2.x},${p2.y}`}
                    fill={strokeColor}
                    fillOpacity="0.9"
                    stroke={strokeColor}
                    strokeWidth={isSelected ? 1.2 : 0.6}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setSelectedEntityId(entity.id);
                    }}
                    className="cursor-pointer"
                  />
                );
              }

              // 单行文本：SVG Y 轴已翻转（scale(1,-1)），文字需再翻回避免镜像
              if (entity.kind === 'text') {
                return (
                  <g key={entity.id} className="cursor-pointer">
                    <text
                      x={entity.x}
                      y={-entity.y - entity.height / 3}
                      transform="scale(1, -1)"
                      fill={strokeColor}
                      fontSize={Math.max(entity.height * 0.35, 6)}
                      fontFamily="JetBrains Mono, monospace"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        setSelectedEntityId(entity.id);
                      }}
                    >
                      {entity.content}
                    </text>
                    {/* 不可见的命中区域（文字本身命中框太小） */}
                    <rect
                      x={entity.x}
                      y={entity.y}
                      width={Math.max(entity.content.length * entity.height * 0.35, 20)}
                      height={entity.height}
                      fill="transparent"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        setSelectedEntityId(entity.id);
                      }}
                    />
                  </g>
                );
              }

              if (entity.kind === 'dimension') {
                if (entity.axis === 'horizontal') {
                  const dimY = entity.y1 - entity.offset;
                  const midX = (entity.x1 + entity.x2) / 2;
                  return (
                    <g
                      key={entity.id}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        setSelectedEntityId(entity.id);
                      }}
                      className="cursor-pointer"
                    >
                      <line x1={entity.x1} y1={entity.y1 - 2} x2={entity.x1} y2={dimY - 3} stroke={strokeColor} strokeWidth="0.6" />
                      <line x1={entity.x2} y1={entity.y2 - 2} x2={entity.x2} y2={dimY - 3} stroke={strokeColor} strokeWidth="0.6" />
                      <line x1={entity.x1} y1={dimY} x2={entity.x2} y2={dimY} stroke={strokeColor} strokeWidth="0.9" />
                      <circle cx={entity.x1} cy={dimY} r="1.4" fill={strokeColor} />
                      <circle cx={entity.x2} cy={dimY} r="1.4" fill={strokeColor} />
                      <text
                        x={midX}
                        y={-dimY + 9}
                        transform="scale(1, -1)"
                        fill={strokeColor}
                        fontSize="8"
                        fontFamily="JetBrains Mono, monospace"
                        textAnchor="middle"
                      >
                        {entity.label}
                      </text>
                    </g>
                  );
                } else {
                  const dimX = entity.x1 + entity.offset;
                  const midY = (entity.y1 + entity.y2) / 2;
                  return (
                    <g
                      key={entity.id}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        setSelectedEntityId(entity.id);
                      }}
                      className="cursor-pointer"
                    >
                      <line x1={entity.x1 + 2} y1={entity.y1} x2={dimX + 3} y2={entity.y1} stroke={strokeColor} strokeWidth="0.6" />
                      <line x1={entity.x2 + 2} y1={entity.y2} x2={dimX + 3} y2={entity.y2} stroke={strokeColor} strokeWidth="0.6" />
                      <line x1={dimX} y1={entity.y1} x2={dimX} y2={entity.y2} stroke={strokeColor} strokeWidth="0.9" />
                      <circle cx={dimX} cy={entity.y1} r="1.4" fill={strokeColor} />
                      <circle cx={dimX} cy={entity.y2} r="1.4" fill={strokeColor} />
                      <text
                        x={dimX + 5}
                        y={-midY + 3}
                        transform="scale(1, -1)"
                        fill={strokeColor}
                        fontSize="8"
                        fontFamily="JetBrains Mono, monospace"
                        textAnchor="start"
                      >
                        {entity.label}
                      </text>
                    </g>
                  );
                }
              }

              return null;
            })}
          </g>
        </svg>

        {doc.entities.length === 0 && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none px-6">
            <div className="max-w-md text-center bg-slate-900/90 border border-slate-700 rounded-lg px-5 py-4">
              <p className="text-sm font-medium text-slate-100">
                当前图纸尚无已执行的确定性实体
              </p>
              <p className="mt-1.5 text-xs text-slate-400 leading-relaxed">
                在左侧输入自然语言需求或选择预设模板生成执行计划，经确定性规则校验后点击「全量确定性执行」渲染工程图纸。
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Bottom Coordinate & Entity Inspector Bar */}
      <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="text-slate-600 min-w-0 truncate">
          {selectedEntity ? (
            <span>
              <strong className="font-semibold text-slate-900">已选中实体：</strong>
              {formatEntitySummary(selectedEntity)} · 图层{' '}
              <span className="font-mono text-slate-800">{selectedEntity.layer}</span>
            </span>
          ) : (
            <span>提示：拖动可平移画布，点击任意几何图形可查看确定性参数。</span>
          )}
        </div>
        <div className="font-mono tabular-nums text-slate-600 whitespace-nowrap shrink-0">
          X: {cursorCoord.x} mm · Y: {cursorCoord.y} mm · 缩放 {Math.round(zoom * 100)}%
        </div>
      </div>
    </section>
  );
};
