import { useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { Button } from './design/ui/button';
import { Modal } from './ui';

export function DangerConfirm({ title, action, cancel = '取消', busy, onClose, onConfirm, children }: {
  title: string; action: string; cancel?: string; busy?: boolean; onClose: () => void; onConfirm: () => void; children: ReactNode;
}) {
  return <Modal title={title} size="compact" onClose={onClose} closeDisabled={busy} footer={<>
    <Button variant="neutral" size="compact" data-autofocus disabled={busy} onClick={onClose}>{cancel}</Button>
    <Button variant="stop" size="compact" busy={busy} onClick={onConfirm}>{action}</Button>
  </>}>{children}</Modal>;
}

export function useDiscardChanges(changed: boolean, close: () => void, message = '当前配置尚未保存。') {
  const [pending, setPending] = useState<(() => void) | undefined>();
  const previous = useRef<HTMLElement | undefined>(undefined);
  const keepEditing = () => {
    setPending(undefined);
    requestAnimationFrame(() => {
      if (previous.current?.isConnected) previous.current.focus({ preventScroll: true });
    });
  };
  const requestChange = (action: () => void) => {
    if (!changed) {
      action();
      return;
    }
    previous.current = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    setPending(() => action);
  };
  return {
    confirming: !!pending,
    requestClose: () => requestChange(close),
    requestChange,
    confirmation: pending && (
      <DangerConfirm title="放弃本次修改？" action="放弃修改" cancel="继续编辑" onClose={keepEditing}
        onConfirm={() => { keepEditing(); pending(); }}><p>{message}</p></DangerConfirm>
    ),
  };
}

/** 保持原编辑弹窗挂载，让取消放弃时恢复焦点、当前步骤和滚动位置。 */
export function DraftModal({ children, onClose, ...modal }: Omit<ComponentProps<typeof Modal>, 'children'> & {
  children: (props: { onClose: () => void; onDirtyChange: (changed: boolean) => void }) => ReactNode;
}) {
  const [changed, onDirtyChange] = useState(false);
  const { requestClose, confirmation } = useDiscardChanges(changed, onClose);
  return <>
    <Modal {...modal} onClose={requestClose} inactive={!!confirmation}>{children({ onClose: requestClose, onDirtyChange })}</Modal>
    {confirmation}
  </>;
}
