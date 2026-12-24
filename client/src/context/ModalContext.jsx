import React, { createContext, useCallback, useContext, useMemo, useState } from "react";
import ConfirmationModal from "../components/common/ConfirmationModal";

const ModalContext = createContext();

export const useModal = () => useContext(ModalContext);

export const ModalProvider = ({ children }) => {
  const [modalConfig, setModalConfig] = useState({
    isOpen: false,
    message: "",
    onConfirm: () => {},
    onCancel: () => {},
  });

  // stable, so opening / closing the confirmation does not re-render every useModal() consumer
  const showConfirm = useCallback((message) => {
    return new Promise((resolve) => {
      setModalConfig({
        isOpen: true,
        message,
        onConfirm: () => {
          setModalConfig((prev) => ({ ...prev, isOpen: false }));
          resolve(true);
        },
        onCancel: () => {
          setModalConfig((prev) => ({ ...prev, isOpen: false }));
          resolve(false);
        },
      });
    });
  }, []);

  const value = useMemo(() => ({ showConfirm }), [showConfirm]);

  return (
    <ModalContext.Provider value={value}>
      {children}
      <ConfirmationModal
        isOpen={modalConfig.isOpen}
        message={modalConfig.message}
        onConfirm={modalConfig.onConfirm}
        onCancel={modalConfig.onCancel}
      />
    </ModalContext.Provider>
  );
};
