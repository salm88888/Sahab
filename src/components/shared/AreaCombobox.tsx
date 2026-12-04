import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, MapPin, Plus, X } from 'lucide-react';

export interface AreaChoice {
  id: number;
  name: string;
  currentPricePerLiter?: number | null;
  isActive?: boolean;
}

interface AreaComboboxProps {
  areas: AreaChoice[];
  selectedAreaId: string;
  typedAreaName: string;
  onChange: (value: { areaId: string; areaName: string }) => void;
  placeholder?: string;
  required?: boolean;
  showPrice?: boolean;
  allowNew?: boolean;
  helperText?: string;
  inputClassName?: string;
}

function normalizeAreaText(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

export const AreaCombobox: React.FC<AreaComboboxProps> = ({
  areas,
  selectedAreaId,
  typedAreaName,
  onChange,
  placeholder = 'اكتب اسم المنطقة أو اختر من القائمة...',
  required = false,
  showPrice = true,
  allowNew = true,
  helperText,
  inputClassName = '',
}) => {
  const [open, setOpen] = useState(false);
  const [showAllOnToggle, setShowAllOnToggle] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Sync displayed text if selectedAreaId is set externally without typedAreaName
  const matchedSelected = useMemo(
    () => areas.find((a) => String(a.id) === String(selectedAreaId)) || null,
    [areas, selectedAreaId]
  );

  const displayValue = typedAreaName !== '' ? typedAreaName : matchedSelected?.name || '';

  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
        setShowAllOnToggle(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  const normalizedQuery = normalizeAreaText(displayValue);

  const exactMatch = useMemo(() => {
    if (!normalizedQuery) return null;
    return (
      areas.find(
        (a) => normalizeAreaText(a.name).toLowerCase() === normalizedQuery.toLowerCase()
      ) || null
    );
  }, [areas, normalizedQuery]);

  const filteredAreas = useMemo(() => {
    if (showAllOnToggle || !normalizedQuery) {
      return areas;
    }
    const qLower = normalizedQuery.toLowerCase();
    return areas.filter((a) => normalizeAreaText(a.name).toLowerCase().includes(qLower));
  }, [areas, normalizedQuery, showAllOnToggle]);

  const handleInputChange = (rawVal: string) => {
    setShowAllOnToggle(false);
    setOpen(true);
    const norm = normalizeAreaText(rawVal);
    const match = norm
      ? areas.find((a) => normalizeAreaText(a.name).toLowerCase() === norm.toLowerCase())
      : null;

    if (match) {
      onChange({ areaId: String(match.id), areaName: rawVal });
    } else {
      onChange({ areaId: '', areaName: rawVal });
    }
  };

  const handleSelectExisting = (area: AreaChoice) => {
    onChange({ areaId: String(area.id), areaName: area.name });
    setOpen(false);
    setShowAllOnToggle(false);
  };

  const handleConfirmNew = () => {
    if (!normalizedQuery) return;
    onChange({ areaId: '', areaName: normalizedQuery });
    setOpen(false);
    setShowAllOnToggle(false);
  };

  const handleClear = () => {
    onChange({ areaId: '', areaName: '' });
    setShowAllOnToggle(true);
    setOpen(true);
    inputRef.current?.focus();
  };

  const handleToggleDropdown = () => {
    if (open) {
      setOpen(false);
      setShowAllOnToggle(false);
    } else {
      setShowAllOnToggle(true);
      setOpen(true);
      inputRef.current?.focus();
    }
  };

  const isCreatingNew = allowNew && normalizedQuery.length > 0 && !exactMatch;

  return (
    <div ref={containerRef} className="relative">
      <div className="relative flex items-center">
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-autocomplete="list"
          required={required}
          value={displayValue}
          onFocus={() => {
            setShowAllOnToggle(true);
            setOpen(true);
          }}
          onChange={(e) => handleInputChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setOpen(false);
              setShowAllOnToggle(false);
            } else if (e.key === 'Enter' && open) {
              if (exactMatch) {
                e.preventDefault();
                handleSelectExisting(exactMatch);
              } else if (filteredAreas.length === 1 && !allowNew) {
                e.preventDefault();
                handleSelectExisting(filteredAreas[0]);
              }
            }
          }}
          placeholder={placeholder}
          className={`w-full rounded-lg border border-slate-300 bg-white pr-3 pl-16 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-sky-600 ${inputClassName}`}
        />
        <div className="absolute left-1.5 flex items-center gap-0.5">
          {displayValue && (
            <button
              type="button"
              onClick={handleClear}
              title="مسح"
              className="p-1 text-slate-400 hover:text-slate-600 rounded cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={handleToggleDropdown}
            title="عرض المناطق المسجلة مسبقاً"
            className="p-1 text-slate-500 hover:text-slate-800 rounded cursor-pointer"
          >
            <ChevronDown
              className={`w-4 h-4 transition-transform ${open ? 'rotate-180' : ''}`}
            />
          </button>
        </div>
      </div>

      {isCreatingNew && !open && (
        <div className="mt-1 flex items-center gap-1 text-[11px] text-sky-700">
          <Plus className="w-3 h-3 shrink-0" />
          <span>سيتم تسجيل «{normalizedQuery}» كمنطقة جديدة في القائمة</span>
        </div>
      )}

      {helperText && !isCreatingNew && (
        <p className="mt-1 text-[11px] text-slate-400">{helperText}</p>
      )}

      {open && (
        <div className="absolute z-50 mt-1 w-full rounded-lg border border-slate-200 bg-white shadow-lg overflow-hidden">
          <div className="flex items-center justify-between px-3 py-1.5 bg-slate-50 border-b border-slate-100 text-[11px] font-medium text-slate-500">
            <span className="inline-flex items-center gap-1">
              <MapPin className="w-3 h-3 text-sky-600" />
              المناطق المدخلة مسبقاً ({areas.length})
            </span>
            {allowNew && <span className="text-sky-700">أو اكتب منطقة جديدة</span>}
          </div>

          <div className="max-h-52 overflow-y-auto divide-y divide-slate-50">
            {isCreatingNew && (
              <button
                type="button"
                onClick={handleConfirmNew}
                className="w-full text-right px-3 py-2.5 text-sm bg-sky-50/80 hover:bg-sky-100/80 text-sky-900 flex items-center justify-between gap-2 cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <Plus className="w-4 h-4 text-sky-700 shrink-0" />
                  إضافة واستخدام المنطقة الجديدة: «{normalizedQuery}»
                </span>
                <span className="text-[11px] font-semibold text-sky-700 shrink-0">جديدة</span>
              </button>
            )}

            {filteredAreas.length === 0 ? (
              <div className="px-3 py-4 text-center text-xs text-slate-500">
                {areas.length === 0
                  ? 'لا توجد مناطق مسجلة مسبقاً بعد. اكتب اسم المنطقة الجديدة أعلاه وسيتم حفظها في القائمة.'
                  : 'لا توجد منطقة مطابقة في القائمة السابقة.'}
              </div>
            ) : (
              filteredAreas.map((area) => {
                const isSelected = String(area.id) === String(selectedAreaId);
                return (
                  <button
                    key={area.id}
                    type="button"
                    onClick={() => handleSelectExisting(area)}
                    className={`w-full text-right px-3 py-2 text-sm flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-sky-50 text-sky-900 font-semibold'
                        : 'text-slate-800 hover:bg-slate-50'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2 min-w-0">
                      {isSelected ? (
                        <Check className="w-3.5 h-3.5 text-sky-700 shrink-0" />
                      ) : (
                        <span className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span className="truncate">{area.name}</span>
                      {area.isActive === false && (
                        <span className="text-[10px] text-amber-700 shrink-0">(متوقفة)</span>
                      )}
                    </span>
                    {showPrice && (
                      <span className="text-xs text-slate-500 tabular-nums shrink-0">
                        {area.currentPricePerLiter !== null &&
                        area.currentPricePerLiter !== undefined
                          ? `${area.currentPricePerLiter} ر.ي/لتر`
                          : 'غير مسعّرة'}
                      </span>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};
