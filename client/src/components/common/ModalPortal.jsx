import React, { useEffect, useRef } from "react";
import ReactDOM from "react-dom";
import Icon from "./Icon";
import "./Modal.css";

// Open modals, oldest first. Escape only closes the top one, and the page scroll
// lock is released when the last one closes (modals can be nested).
const openModals = [];
let savedBodyOverflow = "";

/**
 * @param {Object} props
 * @param {Function} props.onClose
 * @param {Boolean} props.showClose
 * @param {String} props.size
 * @param {String} props.className
 */
const ModalPortal = ({
  children,
  onClose,
  showClose = true,
  size = "large",
  className = "",
}) => {
  const modalRoot = document.getElementById("modal-root");
  const containerRef = useRef(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const token = {};
    if (openModals.length === 0) {
      savedBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
    }
    openModals.push(token);

    // Move keyboard/screen-reader focus into the dialog (unless a field inside already
    // took it with autoFocus) and hand it back to the opener afterwards.
    const opener = document.activeElement;
    const container = containerRef.current;
    if (container && !container.contains(document.activeElement)) {
      container.focus({ preventScroll: true });
    }

    const onKeyDown = (e) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (openModals[openModals.length - 1] !== token) return;
      if (onCloseRef.current) onCloseRef.current();
    };
    document.addEventListener("keydown", onKeyDown);

    return () => {
      document.removeEventListener("keydown", onKeyDown);
      const i = openModals.indexOf(token);
      if (i !== -1) openModals.splice(i, 1);
      if (openModals.length === 0) {
        document.body.style.overflow = savedBodyOverflow;
      }
      if (opener && typeof opener.focus === "function" && document.contains(opener)) {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);

  const overlayMouseDown = React.useRef(false);

  const content = (
    <div
      className="modal-portal-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          overlayMouseDown.current = true;
        }
      }}
      onMouseUp={(e) => {
        if (overlayMouseDown.current && e.target === e.currentTarget) {
          if (onClose) onClose();
        }
        overlayMouseDown.current = false;
      }}
    >
      <div
        ref={containerRef}
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        className={`modal-glass-container ${size === "small" ? "modal-small" : ""} ${className}`}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        {showClose && onClose && (
          <button type="button" className="modal-close-btn" onClick={onClose} aria-label="Close">
            <Icon name="close" modifiers="md" aria-hidden="true" />
          </button>
        )}
        {children}
      </div>
    </div>
  );

  if (!modalRoot) return content;
  return ReactDOM.createPortal(content, modalRoot);
};

export default ModalPortal;
