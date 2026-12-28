import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import HoverTooltip from "../../../components/common/HoverTooltip";

/**
 * Touch-sized stand-in for the spring Dock on narrow screens.
 *
 * Takes the same items as the Dock, but magnification and hover labels need a mouse, so
 * every action shows a short caption under its icon, and the row scrolls sideways when the
 * actions do not fit (the edge with more actions fades out to say so). Disabled actions stay
 * focusable (aria-disabled) and, on touch, explain why they are unavailable through HoverTooltip.
 *
 * @param {Object} props
 * @param {Array<{id?: string, separator?: boolean, icon?: React.ReactNode, label?: string,
 *   shortLabel?: string, active?: boolean, disabled?: boolean, onClick?: Function}>} props.items
 * @param {string} [props.ariaLabel]
 */
const BudgetMobileToolbar = ({ items = [], ariaLabel = "Budget actions" }) => {
  const trackRef = useRef(null);
  const [more, setMore] = useState({ start: false, end: false });

  const measure = useCallback(() => {
    const el = trackRef.current;
    if (!el) return;
    const start = el.scrollLeft > 1;
    const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setMore((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
  }, []);

  useLayoutEffect(measure, [items, measure]);

  useEffect(() => {
    const el = trackRef.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measure]);

  return (
    <div className="budget-mobile-toolbar" role="toolbar" aria-label={ariaLabel}>
      <div
        ref={trackRef}
        className="budget-mobile-toolbar-track"
        data-more-start={more.start ? "" : undefined}
        data-more-end={more.end ? "" : undefined}
        onScroll={measure}
      >
        {items.map((item, index) =>
          item.separator ? (
            <span
              key={`separator-${index}`}
              className="budget-mobile-toolbar-separator"
              aria-hidden="true"
            />
          ) : (
            <HoverTooltip
              key={item.id || index}
              text={item.disabled ? item.label : ""}
              wrapperClassName="budget-mobile-toolbar-slot"
            >
              <button
                type="button"
                className={`budget-mobile-toolbar-btn${item.active ? " is-active" : ""}`}
                aria-label={item.label}
                aria-disabled={item.disabled ? "true" : undefined}
                onClick={item.disabled ? undefined : item.onClick}
              >
                {item.icon}
                <span className="budget-mobile-toolbar-label" aria-hidden="true">
                  {item.shortLabel || item.label}
                </span>
              </button>
            </HoverTooltip>
          )
        )}
      </div>
    </div>
  );
};

export default BudgetMobileToolbar;
