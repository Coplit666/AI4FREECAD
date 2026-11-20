import React, { useMemo, useState } from 'react';
import { Plus, Search } from 'lucide-react';
import { CadModuleCategory, CadModuleDefinition, CadModuleId } from '../core/cadTypes';

interface ModuleCatalogViewProps {
  catalog: CadModuleDefinition[];
  onUpdateDefaultParam: (
    moduleId: CadModuleId,
    paramKey: string,
    value: string | number
  ) => void;
  onInsertModuleToPlan: (moduleId: CadModuleId) => void;
}

const CATEGORY_LABELS: Array<{ id: 'all' | CadModuleCategory; label: string }> = [
  { id: 'all', label: '全部模块' },
  { id: 'layer', label: '图层管理' },
  { id: 'geometry', label: '基础几何' },
  { id: 'feature', label: '加工特征' },
  { id: 'annotation', label: '工程标注' },
];

export const ModuleCatalogView: React.FC<ModuleCatalogViewProps> = ({
  catalog,
  onUpdateDefaultParam,
  onInsertModuleToPlan,
}) => {
  const [category, setCategory] = useState<'all' | CadModuleCategory>('all');
  const [query, setQuery] = useState<string>('');

  const filteredModules = useMemo(() => {
    const q = query.trim().toLowerCase();
    return catalog.filter((m) => {
      const catMatch = category === 'all' || m.category === category;
      const textMatch =
        q.length === 0 ||
        m.name.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q) ||
        m.summary.toLowerCase().includes(q);
      return catMatch && textMatch;
    });
  }, [catalog, category, query]);

  const categoryNameMap: Record<CadModuleCategory, string> = {
    layer: '图层管理',
    geometry: '基础几何',
    feature: '加工特征',
    annotation: '工程标注',
  };

  return (
    <div className="max-w-[1380px] mx-auto px-6 py-6 flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            可配置 CAD 操作模块库
          </h1>
          <p className="mt-1 text-sm text-slate-600 max-w-3xl">
            所有 CAD 绘图与特征加工能力均封装为受控的参数化模块。AI 仅能从该注册表中选型并传递参数，无法直接绘制无约束自由图形。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索模块名称或 ID..."
              aria-label="搜索 CAD 操作模块"
              className="pl-9 pr-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-blue-600 w-56"
            />
          </div>

          <div
            role="group"
            aria-label="按类别筛选模块"
            className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg"
          >
            {CATEGORY_LABELS.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setCategory(cat.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  category === cat.id
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {cat.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {filteredModules.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
          <p className="text-sm font-medium text-slate-800">未找到匹配的 CAD 操作模块</p>
          <p className="mt-1 text-xs text-slate-500">请尝试清空搜索关键词或切换全部分类。</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {filteredModules.map((mod) => (
            <article
              key={mod.id}
              className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4"
            >
              <div className="flex flex-col gap-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="text-xs text-slate-500 flex items-center gap-2">
                      <span>{categoryNameMap[mod.category]}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono">{mod.id}</span>
                      <span aria-hidden="true">·</span>
                      <span>默认图层 {mod.targetLayerDefault}</span>
                    </div>
                    <h2 className="mt-1 font-display text-lg font-semibold text-slate-900">
                      {mod.name}
                    </h2>
                  </div>

                  <button
                    type="button"
                    onClick={() => onInsertModuleToPlan(mod.id)}
                    className="px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-blue-600 rounded-lg transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    插入当前计划
                  </button>
                </div>

                <p className="text-sm text-slate-600 leading-relaxed">{mod.summary}</p>

                <div className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-700 leading-relaxed">
                  <span className="font-semibold text-slate-900">确定性保障：</span>
                  {mod.deterministicGuarantee}
                </div>
              </div>

              {/* Parameter Schema Table */}
              <div className="border-t border-slate-100 pt-3">
                <h3 className="text-xs font-semibold text-slate-700 mb-2">
                  受控参数 Schema 与默认配置
                </h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500">
                        <th className="py-1.5 pr-3 font-medium">参数名</th>
                        <th className="py-1.5 pr-3 font-medium">约束范围</th>
                        <th className="py-1.5 font-medium text-right">默认值</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {mod.parameters.map((param) => {
                        const inputId = `catalog-${mod.id}-${param.key}`;
                        return (
                          <tr key={param.key} className="h-9">
                            <td className="py-1.5 pr-3">
                              <label htmlFor={inputId} className="font-medium text-slate-800">
                                {param.label}
                              </label>
                              <span className="ml-1.5 font-mono text-[11px] text-slate-400">
                                {param.key}
                              </span>
                            </td>
                            <td className="py-1.5 pr-3 font-mono tabular-nums text-slate-500">
                              {param.type === 'number'
                                ? `${param.min ?? '-'} ~ ${param.max ?? '-'} ${param.unit || ''}`
                                : param.type === 'select'
                                ? `${param.options?.length || 0} 项枚举`
                                : '前缀受控字符串'}
                            </td>
                            <td className="py-1.5 text-right">
                              {param.type === 'select' && param.options ? (
                                <select
                                  id={inputId}
                                  value={String(param.defaultValue)}
                                  onChange={(e) =>
                                    onUpdateDefaultParam(mod.id, param.key, e.target.value)
                                  }
                                  className="px-2 py-1 text-xs font-mono bg-white border border-slate-300 rounded w-36"
                                >
                                  {param.options.map((o) => (
                                    <option key={o.value} value={o.value}>
                                      {o.label}
                                    </option>
                                  ))}
                                </select>
                              ) : param.type === 'number' ? (
                                <input
                                  id={inputId}
                                  type="number"
                                  step={param.step ?? 1}
                                  value={param.defaultValue}
                                  onChange={(e) =>
                                    onUpdateDefaultParam(
                                      mod.id,
                                      param.key,
                                      e.target.value === '' ? 0 : Number(e.target.value)
                                    )
                                  }
                                  className="px-2 py-1 text-xs font-mono tabular-nums text-right bg-white border border-slate-300 rounded w-24"
                                />
                              ) : (
                                <input
                                  id={inputId}
                                  type="text"
                                  value={String(param.defaultValue)}
                                  onChange={(e) =>
                                    onUpdateDefaultParam(mod.id, param.key, e.target.value)
                                  }
                                  className="px-2 py-1 text-xs font-mono bg-white border border-slate-300 rounded w-32"
                                />
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
};
