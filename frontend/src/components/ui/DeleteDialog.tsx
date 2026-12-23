import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

interface DeleteDialogProps {
  isOpen: boolean
  onClose: () => void
  onConfirm: () => void
  serverName: string
  isGroup?: boolean
  isUser?: boolean
  /** #1777：一等用户组删除分支（用 userGroups.* 键，不复用 MCP 分组的 groups.*）。 */
  isUserGroup?: boolean
}

const DeleteDialog = ({ isOpen, onClose, onConfirm, serverName, isGroup = false, isUser = false, isUserGroup = false }: DeleteDialogProps) => {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const cancelRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!isOpen) return
    // Esc 关闭 + 初始焦点（对齐 ConfirmDialog 的模态语义）
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', onKey)
    cancelRef.current?.focus()
    return () => window.removeEventListener('keydown', onKey)
  }, [isOpen, busy, onClose])

  if (!isOpen) return null

  const handleConfirm = async () => {
    if (busy) return
    setBusy(true)
    try {
      await onConfirm()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="fixed inset-0 bg-black/50 bg-opacity-30 z-50 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      onClick={() => {
        if (!busy) onClose()
      }}
    >
      <div className="hub-card max-w-md w-full" onClick={(e) => e.stopPropagation()}>
        <div className="p-6">
          <h3 className="text-lg font-medium text-gray-900 mb-3">
            {isUserGroup
              ? t('userGroups.confirmDelete')
              : isUser
              ? t('users.confirmDelete')
              : isGroup
                ? t('groups.confirmDelete')
                : t('server.confirmDelete')}
          </h3>
          <p className="text-gray-500 mb-6">
            {isUserGroup
              ? t('userGroups.deleteWarning', { name: serverName })
              : isUser
              ? t('users.deleteWarning', { username: serverName })
              : isGroup
                ? t('groups.deleteWarning', { name: serverName })
                : t('server.deleteWarning', { name: serverName })}
          </p>
          <div className="flex justify-end space-x-3">
            <button
              ref={cancelRef}
              onClick={onClose}
              disabled={busy}
              className="hub-btn"
            >
              {t('common.cancel')}
            </button>
            <button
              onClick={handleConfirm}
              disabled={busy}
              className="hub-btn danger"
            >
              {busy ? t('common.loading') : t('common.delete')}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

export default DeleteDialog
