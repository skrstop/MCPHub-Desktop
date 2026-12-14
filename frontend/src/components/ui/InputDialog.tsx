import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

interface InputDialogProps {
  isOpen: boolean;
  title: string;
  message?: string;
  placeholder?: string;
  initialValue?: string;
  confirmText?: string;
  cancelText?: string;
  onConfirm: (value: string) => void;
  onClose: () => void;
}

/**
 * 应用内文本输入对话框。桌面端 wry/WKWebView 不实现 window.prompt
 * （恒返回 null），必须用应用内对话框替代。
 */
const InputDialog: React.FC<InputDialogProps> = ({
  isOpen,
  title,
  message,
  placeholder,
  initialValue = '',
  confirmText,
  cancelText,
  onConfirm,
  onClose,
}) => {
  const { t } = useTranslation();
  const [value, setValue] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) {
      setValue(initialValue);
      // 等挂载后聚焦
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [isOpen, initialValue]);

  if (!isOpen) return null;

  const submit = () => {
    onConfirm(value);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
      role="dialog"
      aria-modal="true"
      onKeyDown={(e) => {
        if (e.target === inputRef.current) {
          if (e.key === 'Enter') submit();
        }
        if (e.key === 'Escape') onClose();
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="hub-card w-full max-w-md p-5">
        <h3 className="text-base font-semibold mb-2">{title}</h3>
        {message && <p className="text-sm text-gray-500 dark:text-gray-400 mb-3">{message}</p>}
        <input
          ref={inputRef}
          type="text"
          className="hub-input w-full mb-4"
          value={value}
          placeholder={placeholder}
          onChange={(e) => setValue(e.target.value)}
        />
        <div className="flex justify-end gap-2">
          <button type="button" className="hub-btn" onClick={onClose}>
            {cancelText ?? t('common.cancel')}
          </button>
          <button type="button" className="hub-btn primary" onClick={submit}>
            {confirmText ?? t('common.confirm')}
          </button>
        </div>
      </div>
    </div>
  );
};

export default InputDialog;
