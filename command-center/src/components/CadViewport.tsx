import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Eye, EyeOff, Grid, Maximize2, ZoomIn, ZoomOut } from 'lucide-react';
import { CadDocumentState, CadEntity } from '../core/cadTypes';
import { describeEntity } from '../core/entityDescribe';
import {
  documentBounds,
  fitView,
  gridPitch,
  clampZoom,
} from '../core/viewportMath';

/** A2-1：卡片/区块标题/图层 chip/次级按钮的复用类名（与 App 同一套 slate 口径） */
const CARD = 'flex flex-col bg-white border border-slate-200 rounded-xl overflow-hidden';
const SECTION_HEAD = 'font-display text-sm font-semibold text-slate-900';
const CHIP =
  'px-2.5 py-1 text-xs font-mono rounded-md border inline-flex items-center gap-1.5 transition-colors whitespace-nowrap';
const BTN_GHOST =
  'px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap inline-flex items-center gap-1.5';

interface CadViewportProps {
  doc: CadDocumentState;
  onToggleLayer: (layerName: string) => void;
  /** A1-3：计划已改、视口仍是上次提交图纸（改前基线）——画布上必须说清楚 */
  baselineStale?: boolean;
}

export const CadViewport: React.FC<CadViewportProps> = ({
  doc,
  onToggleLayer,
  baselineStale = false,
}) => {
  const [zoom, setZoom] = useState<number>(1.8);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [showGrid, setShowGrid] = useState<boolean>(true);
  const [selectedEntityId, setSelectedEntityId] = useState<string | null>(null);
  const [cursorCoord, setCursorCoord] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [dragStart, setDragStart] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const svgRef = useRef<SVGSVGElement>(null);

  // K0-1：按全图包络自动取景（九类实体并集），实体集或包络变化即重取景
  const bounds = useMemo(() => documentBounds(doc.entities), [doc.entities]);
  const fitKey = useMemo(() => {
    if (!bounds) return 'empty';
    const r = (n: number) => Number(n.toFixed(2));
    return `${doc.entities.length}:${r(bounds.minX)},${r(bounds.minY)},${r(bounds.maxX)},${r(bounds.maxY)}`;
  }, [doc.entities.length, bounds]);

  useEffect(() => {
    if (!bounds) return;
    const fit = fitView(bounds);
    setZoom(fit.zoom);
    setPan(fit.pan);
    // fitKey 已聚合包络信息，只按它触发即可
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey]);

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
  const grid = useMemo(() => gridPitch(zoom), [zoom]);
  // 原点十字臂长：保持约 10px 屏幕尺寸
  const cross = 10 / zoom;

  const handleFitView = () => {
    if (bounds) {
      const fit = fitView(bounds);
      setZoom(fit.zoom);
      setPan(fit.pan);
    } else {
      setZoom(1.8);
      setPan({ x: 0, y: 0 });
    }
  };

  // A3-1：滚轮缩放（原生监听——React 根上的 onWheel 是 passive，preventDefault 无效）。
  // 以光标为中心：光标处世界坐标在缩放前后保持不动；不碰 fitKey，手动缩放不被自动取景覆盖。
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const deltaY = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      const nextZoom = clampZoom(zoom * Math.exp(-deltaY * 0.0015));
      if (nextZoom === zoom) return;
      const s = nextZoom / zoom;
      const ctm = svg.getScreenCTM();
      if (ctm) {
        const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
        const originX = -viewWidth / 2 - pan.x;
        const originY = -viewHeight / 2 - pan.y;
        const nextOriginX = p.x - (p.x - originX) / s;
        const nextOriginY = p.y - (p.y - originY) / s;
        setPan({
          x: -nextOriginX - 680 / nextZoom / 2,
          y: -nextOriginY - 460 / nextZoom / 2,
        });
      }
      setZoom(nextZoom);
    };
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, [zoom, pan, viewWidth, viewHeight]);

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    // A3-2：用 CTM 换算——容器宽高比 ≠ viewBox（680:460）时存在 letterbox，
    // 按 rect.width/viewWidth 归一会让坐标栏与拖拽手感一起失真。
    const ctm = e.currentTarget.getScreenCTM();
    if (ctm) {
      const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
      // 实体组带 scale(1,-1)：世界 Y = -SVG Y
      setCursorCoord({ x: Math.round(p.x), y: Math.round(-p.y) });
    } else {
      const rect = e.currentTarget.getBoundingClientRect();
      const nx = (e.clientX - rect.left) / rect.width;
      const ny = (e.clientY - rect.top) / rect.height;
      setCursorCoord({
        x: Math.round(-viewWidth / 2 - pan.x + nx * viewWidth),
        y: Math.round(-(-viewHeight / 2 - pan.y + ny * viewHeight)),
      });
    }

    if (isDragging) {
      const scale = ctm
        ? ctm.a
        : e.currentTarget.getBoundingClientRect().width / viewWidth;
      const dx = (e.clientX - dragStart.x) / scale;
      const dy = (e.clientY - dragStart.y) / scale;
      setPan((prev) => ({ x: prev.x + dx, y: prev.y + dy }));
      setDragStart({ x: e.clientX, y: e.clientY });
    }
  };

  // A3-3：键盘平移/缩放/适配/取消选中（只挂 svg，不劫持输入框）
  const handleKeyDown = (e: React.KeyboardEvent<SVGSVGElement>) => {
    const step = (e.shiftKey ? 160 : 40) / zoom;
    switch (e.key) {
      case 'ArrowLeft':
        setPan((p) => ({ ...p, x: p.x + step }));
        break;
      case 'ArrowRight':
        setPan((p) => ({ ...p, x: p.x - step }));
        break;
      case 'ArrowUp':
        setPan((p) => ({ ...p, y: p.y + step }));
        break;
      case 'ArrowDown':
        setPan((p) => ({ ...p, y: p.y - step }));
        break;
      case '+':
      case '=':
        setZoom((z) => clampZoom(z * 1.25));
        break;
      case '-':
      case '_':
        setZoom((z) => clampZoom(z / 1.25));
        break;
      case '0':
      case 'f':
      case 'F':
        handleFitView();
        break;
      case 'Escape':
        setSelectedEntityId(null);
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  const formatEntitySummary = (entity: CadEntity): string => describeEntity(entity);

  return (
    <section aria-label="CAD 几何预览视口" className={CARD}>
      {/* Viewport Toolbar */}
      <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 bg-white">
        <div className="flex items-center gap-3 min-w-0">
          <h2 className={`${SECTION_HEAD} whitespace-nowrap`}>确定性 CAD 几何视口</h2>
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
            onClick={() => setZoom((z) => clampZoom(z * 1.25))}
            aria-label="放大视口"
            className="p-1.5 text-slate-600 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => clampZoom(z / 1.25))}
            aria-label="缩小视口"
            className="p-1.5 text-slate-600 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleFitView}
            aria-label="适配全图"
            className={BTN_GHOST}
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
            className={`${CHIP} ${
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

      {/* Blueprint SVG Canvas（A2-3：高度随视口自适应，SVG meet 只会加 letterbox，不动取景数学） */}
      <div className="relative bg-slate-950 h-[clamp(360px,calc(100vh-460px),720px)] w-full select-none">
        <svg
          ref={svgRef}
          data-testid="cad-svg-canvas"
          viewBox={viewBox}
          tabIndex={0}
          aria-label="CAD 几何画布（方向键平移，+/- 缩放，0 适配，Esc 取消选中）"
          className={`w-full h-full focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/60 focus-visible:ring-inset ${
            isDragging ? 'cursor-grabbing' : 'cursor-crosshair'
          }`}
          onKeyDown={handleKeyDown}
          onMouseDown={(e) => {
            setIsDragging(true);
            setDragStart({ x: e.clientX, y: e.clientY });
          }}
          onMouseMove={handleMouseMove}
          onMouseUp={() => setIsDragging(false)}
          onMouseLeave={() => setIsDragging(false)}
        >
          <defs>
            {/* 网格线宽用 1/zoom 补偿：主/次档线在任何缩放下都保持约 0.5/0.8px 屏幕宽度 */}
            <pattern id="cad-grid-minor" width={grid.minor} height={grid.minor} patternUnits="userSpaceOnUse">
              <path
                d={`M ${grid.minor} 0 L 0 0 0 ${grid.minor}`}
                fill="none"
                stroke="#1e293b"
                strokeWidth={0.8 / zoom}
              />
            </pattern>
            <pattern id="cad-grid-major" width={grid.pitch} height={grid.pitch} patternUnits="userSpaceOnUse">
              <rect width={grid.pitch} height={grid.pitch} fill="url(#cad-grid-minor)" />
              <path
                d={`M ${grid.pitch} 0 L 0 0 0 ${grid.pitch}`}
                fill="none"
                stroke="#334155"
                strokeWidth={1.2 / zoom}
              />
            </pattern>
          </defs>

          {showGrid && (
            <rect
              x={-viewWidth / 2 - pan.x}
              y={-viewHeight / 2 - pan.y}
              width={viewWidth}
              height={viewHeight}
              fill="url(#cad-grid-major)"
            />
          )}

          {/* World Origin Crosshair (0, 0) —— 臂长随缩放保持屏幕尺寸恒定 */}
          <g stroke="#475569" strokeWidth={0.8 / zoom}>
            <line x1={-cross} y1={0} x2={cross} y2={0} />
            <line x1={0} y1={-cross} x2={0} y2={cross} />
            <circle cx="0" cy="0" r={cross * 0.18} fill="none" />
          </g>

          {/* Render CAD Geometry Entities (SVG Y inverted via scale(1, -1) for Cartesian CAD coords) */}
          <g transform="scale(1, -1)">
            {visibleEntities.map((entity) => {
              const color = layerColorMap.get(entity.layer) || '#F8FAFC';
              const isSelected = entity.id === selectedEntityId;
              const strokeColor = isSelected ? '#60A5FA' : color;
              // A3-4：选中态除换色外加一圈发光，缩放到全图尺度时也能一眼找到
              const selStyle = isSelected
                ? { filter: 'drop-shadow(0 0 3px #60A5FA)' }
                : undefined;

              if (entity.kind === 'plate') {
                // M-M 场地要素观感：用地边界 = 虚线无填充（范围框，不是实体）；道路 = 浅填充
                const isSite = entity.layer === 'CAD_SITE';
                const isRoad = entity.layer === 'CAD_ROAD';
                return (
                  <rect
                    key={entity.id}
                    x={entity.x}
                    y={entity.y}
                    width={entity.width}
                    height={entity.height}
                    rx={entity.cornerRadius}
                    ry={entity.cornerRadius}
                    fill={isSite ? 'none' : '#0F172A'}
                    fillOpacity={isSite ? '0' : isRoad ? '0.18' : '0.45'}
                    stroke={strokeColor}
                    strokeWidth={isSelected ? 1.8 : 1.2}
                    strokeDasharray={isSite ? '6 3' : undefined}
                    vectorEffect="non-scaling-stroke"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setSelectedEntityId(entity.id);
                    }}
                    className="cursor-pointer" style={selStyle}
                  />
                );
              }

              if (entity.kind === 'circle') {
                const r = entity.diameter / 2;
                // 圆池（CAD_TANK）按池体观感渲染：与矩形池同填充、不画机械十字线（中心线由 ADD_CENTERLINES 给）
                const isTank = entity.layer === 'CAD_TANK';
                // M-M 方位标外圈（CAD_DIM）同样不画机械十字线——指北针的指向由三角表达
                const isNorth = entity.layer === 'CAD_DIM';
                return (
                  <g
                    key={entity.id}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setSelectedEntityId(entity.id);
                    }}
                    className="cursor-pointer" style={selStyle}
                  >
                    <circle
                      cx={entity.cx}
                      cy={entity.cy}
                      r={r}
                      fill={isTank ? '#0F172A' : isNorth ? 'none' : '#020617'}
                      fillOpacity={isTank ? '0.45' : isNorth ? '0' : '0.85'}
                      stroke={strokeColor}
                      strokeWidth={isSelected ? 1.6 : 1.1}
                      vectorEffect="non-scaling-stroke"
                    />
                    {!isTank && !isNorth && (
                      <>
                        <line
                          x1={entity.cx - r - 2}
                          y1={entity.cy}
                          x2={entity.cx + r + 2}
                          y2={entity.cy}
                          stroke={strokeColor}
                          strokeOpacity="0.45"
                          strokeWidth="0.5"
                          vectorEffect="non-scaling-stroke"
                        />
                        <line
                          x1={entity.cx}
                          y1={entity.cy - r - 2}
                          x2={entity.cx}
                          y2={entity.cy + r + 2}
                          stroke={strokeColor}
                          strokeOpacity="0.45"
                          strokeWidth="0.5"
                          vectorEffect="non-scaling-stroke"
                        />
                      </>
                    )}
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
                    vectorEffect="non-scaling-stroke"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setSelectedEntityId(entity.id);
                    }}
                    className="cursor-pointer" style={selStyle}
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
                    vectorEffect="non-scaling-stroke"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setSelectedEntityId(entity.id);
                    }}
                    className="cursor-pointer" style={selStyle}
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
                    vectorEffect="non-scaling-stroke"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setSelectedEntityId(entity.id);
                    }}
                    className="cursor-pointer" style={selStyle}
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
                    vectorEffect="non-scaling-stroke"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setSelectedEntityId(entity.id);
                    }}
                    className="cursor-pointer" style={selStyle}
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
                    vectorEffect="non-scaling-stroke"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      setSelectedEntityId(entity.id);
                    }}
                    className="cursor-pointer" style={selStyle}
                  />
                );
              }

              // 单行文本：SVG Y 轴已翻转（scale(1,-1)），文字需再翻回避免镜像
              if (entity.kind === 'text') {
                return (
                  <g key={entity.id} className="cursor-pointer" style={selStyle}>
                    <text
                      x={entity.x}
                      y={-entity.y - entity.height / 3}
                      transform="scale(1, -1)"
                      fill={strokeColor}
                      fontSize={Math.max(entity.height * 0.35, 8 / zoom)}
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
                      className="cursor-pointer" style={selStyle}
                    >
                      <line x1={entity.x1} y1={entity.y1 - 2} x2={entity.x1} y2={dimY - 3} stroke={strokeColor} strokeWidth="0.6" vectorEffect="non-scaling-stroke" />
                      <line x1={entity.x2} y1={entity.y2 - 2} x2={entity.x2} y2={dimY - 3} stroke={strokeColor} strokeWidth="0.6" vectorEffect="non-scaling-stroke" />
                      <line x1={entity.x1} y1={dimY} x2={entity.x2} y2={dimY} stroke={strokeColor} strokeWidth="0.9" vectorEffect="non-scaling-stroke" />
                      <circle cx={entity.x1} cy={dimY} r={Math.max(1.4, 1.2 / zoom)} fill={strokeColor} />
                      <circle cx={entity.x2} cy={dimY} r={Math.max(1.4, 1.2 / zoom)} fill={strokeColor} />
                      <text
                        x={midX}
                        y={-dimY + 9}
                        transform="scale(1, -1)"
                        fill={strokeColor}
                        fontSize={8 / zoom}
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
                      className="cursor-pointer" style={selStyle}
                    >
                      <line x1={entity.x1 + 2} y1={entity.y1} x2={dimX + 3} y2={entity.y1} stroke={strokeColor} strokeWidth="0.6" vectorEffect="non-scaling-stroke" />
                      <line x1={entity.x2 + 2} y1={entity.y2} x2={dimX + 3} y2={entity.y2} stroke={strokeColor} strokeWidth="0.6" vectorEffect="non-scaling-stroke" />
                      <line x1={dimX} y1={entity.y1} x2={dimX} y2={entity.y2} stroke={strokeColor} strokeWidth="0.9" vectorEffect="non-scaling-stroke" />
                      <circle cx={dimX} cy={entity.y1} r={Math.max(1.4, 1.2 / zoom)} fill={strokeColor} />
                      <circle cx={dimX} cy={entity.y2} r={Math.max(1.4, 1.2 / zoom)} fill={strokeColor} />
                      <text
                        x={dimX + 5}
                        y={-midY + 3}
                        transform="scale(1, -1)"
                        fill={strokeColor}
                        fontSize={8 / zoom}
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

        {/* A1-3：计划已改而图纸未重跑——画布上必须说清"这是改前基线" */}
        {baselineStale && doc.entities.length > 0 && (
          <div className="absolute left-3 top-3 px-2.5 py-1 rounded-md bg-amber-950/90 border border-amber-500/60 text-[11px] font-medium text-amber-200 pointer-events-none">
            改前基线 · 尚未反映当前计划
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
              <span className="text-slate-400"> · Esc 取消选中</span>
            </span>
          ) : (
            <span>
              提示：拖动或方向键平移 · 滚轮缩放 · 点击任意几何图形可查看确定性参数。
            </span>
          )}
        </div>
        <div className="font-mono tabular-nums text-slate-600 whitespace-nowrap shrink-0">
          X: {cursorCoord.x} mm · Y: {cursorCoord.y} mm · 缩放 {Math.round(zoom * 100)}%
        </div>
      </div>
    </section>
  );
};
